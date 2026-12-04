import { vi, afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { PhysicsSection } from '@ui/panels/PhysicsSection';
import { DriveRunCard } from '@ui/panels/drives/DriveRunCard';
import { TruthBadge } from '@ui/panels/drives/TruthBadge';
import { readDriveRuns, readSizing, readTruth, asDatasheetMotor } from '@ui/panels/drives/driveData';
import { useStore } from '@ui/store';
import { useDynamicsPlaybackStore } from '@ui/store/dynamicsPlaybackStore';
import { useFocusStore } from '@ui/store/focusStore';
import { setPhysicsEngine } from '@core/dynamics/physicsEngine';
import { createMujocoPhysics } from '@physics-mujoco/mujocoPhysics';
import { resetStore } from '../helpers/componentEntities';
import { connectFakeBackend } from '../helpers/fakeBackend';
import { answerDispatch, localDispatch, spyDispatch } from '../helpers/storeTestHelpers';
import { driveRunFixture } from '../helpers/driveFixtures';
import { INDUCTION_SHEET, MACHINE_SOURCE, PMSM_SHEET, STEPPER_SHEET, THERMAL } from '../unit/drives/machineFixtures';

beforeAll(async () => {
  setPhysicsEngine(await createMujocoPhysics());
});
afterAll(() => setPhysicsEngine(null));

const DC_SHEET = {
  nominalVoltageV: 48,
  terminalResistanceOhm: 1.13,
  terminalInductanceH: 0.00033,
  torqueConstantNmPerA: 0.0603,
  rotorInertiaKgM2: 0.0000137,
  noLoadCurrentA: 0.0686,
  stallTorqueNm: 2.56,
  noLoadSpeedRpm: 7590,
  speedConstantRpmPerV: 158,
  nominalCurrentA: 1,
  thermal: THERMAL,
};

function buildShaft(): string {
  const disc = localDispatch('add_cylinder', { radius: 20, height: 10, axis: [0, 1, 0] }).affected[0]!;
  const bodyId = localDispatch('add_rigid_body', { entityIds: [disc], name: 'rotor' }).affected[0]!;
  const jointId = localDispatch('add_body_joint', { kind: 'revolute', child: bodyId, anchor: [0, 0, 0], axis: [0, 1, 0] }).affected[0]!;
  localDispatch('set_gravity', { gravity: [0, 0, 0] });
  return jointId;
}

type Kind = 'dc' | 'pmsm' | 'stepper' | 'induction';
const SHEETS = {
  dc: { datasheet: DC_SHEET },
  pmsm: { pmsmDatasheet: PMSM_SHEET },
  stepper: { stepperDatasheet: STEPPER_SHEET },
  induction: { inductionDatasheet: INDUCTION_SHEET },
} as const;

function addMotor(joint: string, kind: Kind): string {
  return localDispatch('add_motor', { joint, kind, ...SHEETS[kind], source: MACHINE_SOURCE }).affected[0]!;
}

const addProfile = (id: string, quantity: string, unit: string, to: number): void => {
  localDispatch('add_motion_profile', { id, quantity, unit, segments: [{ kind: 'move', law: 'linear', to, duration: 1 }] });
};

function storedMotor(kind: Kind): ReturnType<typeof asDatasheetMotor> {
  const id = addMotor(buildShaft(), kind);
  return asDatasheetMotor(useStore.getState().document.dynamics?.motors[id]);
}

const originalDispatch = useStore.getInitialState().dispatch;
const byId = (id: string): HTMLInputElement => screen.getByTestId(id) as HTMLInputElement;
const type = (id: string, value: string): void => void fireEvent.change(byId(id), { target: { value } });

describe('Drives panel', () => {
  beforeEach(() => {
    resetStore();
    useDynamicsPlaybackStore.setState({ result: null, time: 0, playing: false });
    useFocusStore.setState({ focus: null });
  });
  let disconnect: (() => void) | null = null;
  afterEach(() => {
    disconnect?.();
    disconnect = null;
    useStore.setState({ dispatch: originalDispatch });
  });

  describe('drive editor per motor kind', () => {
    it('pmsm: no voltage mode; a torque profile + current limit dispatch set_motor_drive', () => {
      const motor = addMotor(buildShaft(), 'pmsm');
      addProfile('tq', 'torque', 'N*m', 0.5);
      const spy = spyDispatch();
      render(<PhysicsSection />);
      const modes = within(screen.getByTestId(`drive-mode-${motor}`))
        .getAllByRole('option')
        .map((o) => (o as HTMLOptionElement).value);
      expect(modes).toEqual(['torque', 'velocity', 'position', 'prescribed']);
      type(`drive-currentLimitA-${motor}`, '12');
      fireEvent.click(screen.getByTestId(`drive-apply-${motor}`));
      expect(spy).not.toHaveBeenCalled();
      expect(screen.getByRole('alert')).toHaveTextContent('Pick the torque profile the torque mode follows.');
      fireEvent.change(screen.getByTestId(`drive-profile-${motor}`), { target: { value: 'tq' } });
      fireEvent.click(screen.getByTestId(`drive-apply-${motor}`));
      expect(spy).toHaveBeenCalledWith(
        'set_motor_drive',
        { motor, mode: 'torque', profile: 'tq', currentLimitA: 12 },
        expect.objectContaining({ onResult: expect.any(Function) }),
      );
    });

    it('stepper: position profile with a step division reaches the document', async () => {
      const motor = addMotor(buildShaft(), 'stepper');
      addProfile('pos', 'position', 'deg', 90);
      render(<PhysicsSection />);
      expect(within(screen.getByTestId(`drive-mode-${motor}`)).getAllByRole('option')).toHaveLength(2);
      fireEvent.change(screen.getByTestId(`drive-mode-${motor}`), { target: { value: 'position' } });
      fireEvent.change(screen.getByTestId(`drive-profile-${motor}`), { target: { value: 'pos' } });
      type(`drive-stepDivision-${motor}`, '4');
      expect(screen.queryByTestId(`drive-busVoltageV-${motor}`)).toBeNull();
      fireEvent.click(screen.getByTestId(`drive-apply-${motor}`));
      await waitFor(() =>
        expect(useStore.getState().document.dynamics?.drives?.[motor]).toMatchObject({ mode: 'position', profile: 'pos', stepDivision: 4 }),
      );
      expect(screen.getByTestId(`drive-facts-${motor}`)).toHaveTextContent('Step division1/4');
    });

    it('induction: the supply frequency is required for a direct-on-line voltage; V/f takes a frequency profile', async () => {
      const motor = addMotor(buildShaft(), 'induction');
      addProfile('vf', 'frequency', 'Hz', 50);
      const spy = spyDispatch();
      render(<PhysicsSection />);
      type(`drive-volts-${motor}`, '230');
      fireEvent.click(screen.getByTestId(`drive-apply-${motor}`));
      expect(screen.getByRole('alert')).toHaveTextContent('Enter the supply frequency (Hz).');
      type(`drive-frequencyHz-${motor}`, '50');
      fireEvent.click(screen.getByTestId(`drive-apply-${motor}`));
      expect(spy).toHaveBeenLastCalledWith(
        'set_motor_drive',
        { motor, mode: 'voltage', volts: 230, frequencyHz: 50 },
        expect.objectContaining({ onResult: expect.any(Function) }),
      );
      fireEvent.change(screen.getByTestId(`drive-mode-${motor}`), { target: { value: 'frequency' } });
      expect(screen.queryByTestId(`drive-currentLimitA-${motor}`)).toBeNull();
      fireEvent.change(screen.getByTestId(`drive-profile-${motor}`), { target: { value: 'vf' } });
      fireEvent.click(screen.getByTestId(`drive-apply-${motor}`));
      expect(spy).toHaveBeenLastCalledWith('set_motor_drive', { motor, mode: 'frequency', profile: 'vf' }, expect.anything());
    });

    it('dc: the other modes sit behind the constant-voltage editor; a velocity loop sends its tuning', () => {
      const motor = addMotor(buildShaft(), 'dc');
      addProfile('spin', 'velocity', 'rpm', 1000);
      const spy = spyDispatch();
      render(<PhysicsSection />);
      expect(screen.getByTestId(`motor-volts-${motor}`)).toBeInTheDocument();
      fireEvent.change(screen.getByTestId(`drive-mode-${motor}`), { target: { value: 'velocity' } });
      fireEvent.change(screen.getByTestId(`drive-profile-${motor}`), { target: { value: 'spin' } });
      type(`drive-sampleHz-${motor}`, '1000');
      type(`drive-bandwidthHz-${motor}`, '20');
      fireEvent.click(screen.getByTestId(`drive-apply-${motor}`));
      expect(spy).toHaveBeenCalledWith(
        'set_motor_drive',
        { motor, mode: 'velocity', profile: 'spin', sampleHz: 1000, tune: { bandwidthHz: 20, dampingRatio: 0.7 } },
        expect.anything(),
      );
    });

    it('a refusal of the command is shown as written', () => {
      const motor = addMotor(buildShaft(), 'pmsm');
      addProfile('tq', 'torque', 'N*m', 0.5);
      render(<PhysicsSection />);
      answerDispatch({ summary: 'set_motor_drive rejected [DRV_CONTROL_RATE]: nope', changed: false });
      fireEvent.change(screen.getByTestId(`drive-profile-${motor}`), { target: { value: 'tq' } });
      fireEvent.click(screen.getByTestId(`drive-apply-${motor}`));
      expect(screen.getByRole('alert')).toHaveTextContent('set_motor_drive rejected [DRV_CONTROL_RATE]: nope');
    });
  });

  describe('creating a motor and a profile', () => {
    it('Add motor sends add_motor kind dc with the typed sheet and source, and the document gains the motor', async () => {
      const joint = buildShaft();
      const spy = spyDispatch();
      render(<PhysicsSection />);
      fireEvent.change(screen.getByTestId('new-motor-joint'), { target: { value: joint } });
      type('new-motor-nominalVoltageV', '48');
      type('new-motor-terminalResistanceOhm', '1.13');
      type('new-motor-torqueConstantNmPerA', '0.0603');
      type('new-motor-rotorInertiaKgM2', '1.37e-5');
      fireEvent.click(screen.getByTestId('new-motor-apply'));
      expect(screen.getByRole('alert')).toHaveTextContent('Name where the datasheet numbers come from.');
      type('new-motor-source', 'maxon RE 40');
      fireEvent.change(screen.getByTestId('new-motor-grade'), { target: { value: 'A' } });
      fireEvent.click(screen.getByTestId('new-motor-apply'));
      expect(spy).toHaveBeenCalledWith(
        'add_motor',
        {
          joint,
          kind: 'dc',
          datasheet: { nominalVoltageV: 48, terminalResistanceOhm: 1.13, torqueConstantNmPerA: 0.0603, rotorInertiaKgM2: 1.37e-5 },
          source: { name: 'maxon RE 40', grade: 'A' },
        },
        expect.anything(),
      );
      act(() => useStore.setState({ dispatch: originalDispatch }));
      fireEvent.click(screen.getByTestId('new-motor-apply'));
      await waitFor(() => expect(Object.values(useStore.getState().document.dynamics?.motors ?? {})).toHaveLength(1));
    });

    it('an inconsistent datasheet is refused by the command and its reason is shown', async () => {
      const joint = buildShaft();
      render(<PhysicsSection />);
      fireEvent.change(screen.getByTestId('new-motor-joint'), { target: { value: joint } });
      type('new-motor-nominalVoltageV', '48');
      type('new-motor-terminalResistanceOhm', '1.13');
      type('new-motor-torqueConstantNmPerA', '0.0603');
      type('new-motor-rotorInertiaKgM2', '1.37e-5');
      type('new-motor-noLoadCurrentA', '-1');
      type('new-motor-source', 'x');
      fireEvent.click(screen.getByTestId('new-motor-apply'));
      await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(/add_motor/));
      expect(Object.keys(useStore.getState().document.dynamics?.motors ?? {})).toHaveLength(0);
    });

    it('New profile sends add_motion_profile; the stored profile is listed with its plot and peaks', async () => {
      buildShaft();
      const spy = spyDispatch();
      render(<PhysicsSection />);
      fireEvent.change(screen.getByTestId('new-profile-quantity'), { target: { value: 'position' } });
      expect(byId('new-profile-unit').value).toBe('deg');
      fireEvent.change(screen.getByTestId('new-profile-segment-0-to'), { target: { value: '90' } });
      fireEvent.change(screen.getByTestId('new-profile-segment-0-duration'), { target: { value: '1' } });
      fireEvent.click(screen.getByTestId('new-profile-add-segment'));
      fireEvent.change(screen.getByTestId('new-profile-segment-1-kind'), { target: { value: 'dwell' } });
      fireEvent.change(screen.getByTestId('new-profile-segment-1-duration'), { target: { value: '0.5' } });
      fireEvent.click(screen.getByTestId('new-profile-apply'));
      expect(spy).toHaveBeenCalledWith(
        'add_motion_profile',
        {
          quantity: 'position',
          unit: 'deg',
          segments: [
            { kind: 'move', law: 'cycloidal', to: 90, duration: 1 },
            { kind: 'dwell', duration: 0.5 },
          ],
        },
        expect.anything(),
      );
      act(() => useStore.setState({ dispatch: originalDispatch }));
      fireEvent.click(screen.getByTestId('new-profile-apply'));
      await waitFor(() => expect(screen.getByTestId('physics-profiles')).toBeInTheDocument());
      const [profileId] = Object.keys(useStore.getState().document.dynamics?.profiles ?? {});
      expect(screen.getByTestId(`profile-plot-${profileId}-plot`)).toBeInTheDocument();
      expect(screen.getByTestId(`profile-peaks-${profileId}`)).toHaveTextContent(/1\.5 s/);
    });
  });

  describe('run, charts, sizing and truth', () => {
    it('shows the per-motor numbers, the electrical charts, the torque-speed chart, the ledger, sizing and the truth badge', async () => {
      const motor = addMotor(buildShaft(), 'dc');
      localDispatch('set_motor_drive', { motor, mode: 'voltage', volts: 48 });
      disconnect = connectFakeBackend();
      render(<PhysicsSection />);
      fireEvent.change(screen.getByTestId('drive-duration'), { target: { value: '0.2' } });
      fireEvent.click(screen.getByTestId('drive-simulate'));
      await waitFor(() => expect(screen.getByTestId(`drive-run-${motor}`)).toBeInTheDocument(), { timeout: 30_000 });
      const card = screen.getByTestId(`drive-run-${motor}`);
      expect(screen.getByTestId(`drive-numbers-${motor}`)).toHaveTextContent(/Peak winding current/);
      expect(screen.getByTestId(`drive-numbers-${motor}`)).toHaveTextContent(/Peak joint torque/);
      expect(within(card).getByTestId(`drive-current-${motor}-plot`)).toBeInTheDocument();
      expect(within(card).getByTestId(`drive-voltage-${motor}-plot`)).toBeInTheDocument();
      expect(within(card).getByTestId(`drive-thermal-${motor}-plot`)).toBeInTheDocument();
      expect(within(card).getByTestId(`drive-torque-speed-${motor}-dots`).querySelectorAll('circle').length).toBeGreaterThan(1);
      expect(screen.getByTestId(`drive-verified-${motor}`)).toHaveTextContent('datasheet consistent (check_motor_data) · grade A');
      expect(screen.getByTestId('physics-ledger')).toBeInTheDocument();
      fireEvent.click(screen.getByTestId(`drive-size-${motor}`));
      await waitFor(() => expect(screen.getByTestId(`drive-sizing-verdict-${motor}`)).toHaveTextContent(/Sizing: (ok|marginal|over)/), {
        timeout: 30_000,
      });
      fireEvent.click(screen.getByTestId('drive-check-truth'));
      await waitFor(() => expect(screen.getByTestId('drive-truth')).toBeInTheDocument(), { timeout: 60_000 });
      expect(screen.getByTestId('drive-truth')).toHaveAttribute('data-verdict', expect.stringMatching(/^(trusted|plausible|not_trusted)$/));
      expect(screen.getByTestId('drive-truth-badge')).toHaveTextContent(/Motion truth: /);
      expect(screen.queryByTestId('drive-truth-stale')).toBeNull();
      act(() => void localDispatch('set_motor_drive', { motor, mode: 'voltage', volts: 7 }));
      await waitFor(() => expect(screen.getByTestId('drive-truth-stale')).toHaveTextContent(/Stale/));
    }, 120_000);

    it('editing the drive after a run marks the numbers stale; size_drive gets no duration unless typed', async () => {
      const motor = addMotor(buildShaft(), 'dc');
      localDispatch('set_motor_drive', { motor, mode: 'voltage', volts: 48 });
      disconnect = connectFakeBackend();
      render(<PhysicsSection />);
      type('drive-duration', '0.2');
      fireEvent.click(screen.getByTestId('drive-simulate'));
      await waitFor(() => expect(screen.getByTestId(`drive-run-${motor}`)).toBeInTheDocument(), { timeout: 30_000 });
      expect(screen.queryByTestId('drive-stale')).toBeNull();
      type('drive-duration', '');
      fireEvent.click(screen.getByTestId(`drive-size-${motor}`));
      await waitFor(() => expect(screen.getByTestId(`drive-size-${motor}`)).not.toBeDisabled(), { timeout: 30_000 });
      const bodies = vi
        .mocked(globalThis.fetch)
        .mock.calls.map(([, init]) => JSON.parse(String(init?.body)) as { name: string; params: Record<string, unknown> });
      expect(bodies.find((b) => b.name === 'size_drive')?.params).toEqual({ motor });
      expect(bodies.find((b) => b.name === 'simulate_motion')?.params).toMatchObject({ duration: 0.2 });
      act(() => void localDispatch('set_motor_drive', { motor, mode: 'voltage', volts: 12 }));
      await waitFor(() => expect(screen.getByTestId('drive-stale')).toHaveTextContent(/Stale/));
    }, 60_000);

    it('a refused run shows the command refusal and no charts', async () => {
      const motor = addMotor(buildShaft(), 'dc');
      localDispatch('set_motor_drive', { motor, mode: 'voltage', volts: 48 });
      disconnect = connectFakeBackend();
      render(<PhysicsSection />);
      fireEvent.change(screen.getByTestId('drive-duration'), { target: { value: '-1' } });
      fireEvent.click(screen.getByTestId('drive-simulate'));
      await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(/simulate_motion/), { timeout: 30_000 });
      expect(screen.queryByTestId(`drive-run-${motor}`)).toBeNull();
    }, 40_000);
  });

  describe('from stored results (no engine)', () => {
    it('DriveRunCard draws its charts and numbers from the data.drives of a run', () => {
      const run = readDriveRuns(driveRunFixture())?.[0];
      if (run === undefined) throw new Error('fixture');
      render(<DriveRunCard run={run} motor={storedMotor('dc')} sizing={undefined} sizingBusy={false} onSize={() => {}} />);
      expect(screen.getByTestId('drive-numbers-m1')).toHaveTextContent('Peak winding current3 A');
      expect(screen.getByTestId('drive-numbers-m1')).toHaveTextContent('RMS joint torque0.4 N·m');
      expect(screen.getByTestId('drive-thermal-m1-plot')).toBeInTheDocument();
      const legend = screen.getByTestId('drive-torque-speed-m1').textContent ?? '';
      expect(legend).toMatch(/continuous torque/);
      expect(legend).toMatch(/peak torque/);
    });

    it('the datasheet chip is ok only for a consistent sheet of grade A or B', () => {
      const fixture = driveRunFixture() as { drives: { m1: { sourceGrade: string } } };
      fixture.drives.m1.sourceGrade = 'C';
      const run = readDriveRuns(fixture)?.[0];
      if (run === undefined) throw new Error('fixture');
      render(<DriveRunCard run={run} motor={undefined} sizing={undefined} sizingBusy={false} onSize={() => {}} />);
      const chip = screen.getByTestId('drive-verified-m1');
      expect(chip).toHaveTextContent('datasheet consistent (check_motor_data) · grade C');
      expect(chip.className).toContain('panel__status--warn');
      expect(screen.getByTestId('drive-envelope-missing-m1')).toBeInTheDocument();
    });

    it('a consistent grade A sheet is ok; the current is named per kind; a pmsm draws its own envelope', () => {
      const run = readDriveRuns(driveRunFixture())?.[0];
      if (run === undefined) throw new Error('fixture');
      render(<DriveRunCard run={run} motor={storedMotor('pmsm')} sizing={undefined} sizingBusy={false} onSize={() => {}} />);
      expect(screen.getByTestId('drive-verified-m1').className).toContain('panel__status--ok');
      expect(screen.getByTestId('drive-numbers-m1')).toHaveTextContent('Peak phase-current amplitude3 A');
      expect(screen.getByTestId('drive-torque-speed-m1').textContent).toMatch(/torque envelope/);
      expect(screen.getByTestId('drive-torque-speed-m1').textContent).not.toMatch(/continuous torque/);
    });

    it('sizing lists what it could not evaluate, warns and says it is not approved', () => {
      const run = readDriveRuns(driveRunFixture())?.[0];
      const sizing = readSizing({
        motor: 'm1',
        verdict: 'ok',
        margins: { peak_current: 0.5 },
        limiting: { factor: 'peak_current', margin: 0.5 },
        findings: [],
        notEvaluated: ['rms_current: the sheet gives no nominal current'],
      });
      if (run === undefined || sizing === null) throw new Error('fixture');
      render(<DriveRunCard run={run} motor={undefined} sizing={sizing} sizingBusy={false} onSize={() => {}} />);
      expect(screen.getByTestId('drive-sizing-verdict-m1').className).toContain('panel__status--warn');
      expect(screen.getByTestId('drive-not-evaluated-m1')).toHaveTextContent(
        'Not evaluated: rms_current: the sheet gives no nominal current',
      );
      expect(screen.getByTestId('drive-sizing-m1')).toHaveTextContent('not approved');
    });

    it('draws the sizing margins as bars, tightest first, an overloaded factor in red', () => {
      const run = readDriveRuns(driveRunFixture())?.[0];
      const sizing = readSizing({
        motor: 'm1',
        verdict: 'over',
        margins: { rms_current: 0.25, peak_current: -0.2 },
        limiting: { factor: 'peak_current', margin: -0.2 },
        findings: [],
        notEvaluated: [],
      });
      if (run === undefined || sizing === null) throw new Error('fixture');
      render(<DriveRunCard run={run} motor={undefined} sizing={sizing} sizingBusy={false} onSize={() => {}} />);
      const rows = within(screen.getByTestId('drive-margins-m1')).getAllByRole('listitem');
      expect(rows.map((row) => row.textContent)).toEqual(['Margin peak current-20 %', 'Margin rms current+25 %']);
      const over = within(rows[0]!).getByRole('img');
      expect(over.getAttribute('aria-label')).toBe('peak current: 125 % of the capacity used');
      expect(over.className).toContain('ratio-bar--bad');
      expect(within(rows[1]!).getByRole('img').className).toContain('ratio-bar--ok');
    });

    it('a sizing refusal is shown in the card', () => {
      const run = readDriveRuns(driveRunFixture())?.[0];
      if (run === undefined) throw new Error('fixture');
      render(
        <DriveRunCard run={run} motor={undefined} sizing="size_drive rejected: motor has no drive" sizingBusy={false} onSize={() => {}} />,
      );
      expect(screen.getByTestId('drive-sizing-error-m1')).toHaveTextContent('size_drive rejected: motor has no drive');
    });

    it('the truth badge names the verdict, the counts and what is open, worst first', () => {
      const truth = readTruth({
        verdict: 'not_trusted',
        verdictScope: 'all outputs',
        items: [
          { code: 'DRV_PARAM_UNSOURCED', status: 'warn', remediation: 'Give these inputs a source.' },
          { code: 'DRV_STEPS_LOST', status: 'fail', remediation: 'Lower the load.' },
          { code: 'DRV_LEDGER_CLOSURE', status: 'pass', remediation: '' },
        ],
        provenance: [{ id: 'm1', grade: 'C' }],
      });
      if (truth === null) throw new Error('fixture');
      render(<TruthBadge truth={truth} />);
      expect(screen.getByTestId('drive-truth')).toHaveAttribute('data-verdict', 'not_trusted');
      expect(screen.getByTestId('drive-truth-badge')).toHaveTextContent('Motion truth: Not trusted');
      expect(screen.getByTestId('drive-truth')).toHaveTextContent('1 fail · 1 warn · 0 not run · 1 pass');
      expect(screen.getByTestId('drive-truth')).toHaveTextContent('weakest input m1 (grade C)');
      const items = within(screen.getByTestId('drive-truth-items')).getAllByRole('listitem');
      expect(items[0]).toHaveTextContent('DRV_STEPS_LOST');
      expect(items[1]).toHaveTextContent('DRV_PARAM_UNSOURCED');
      expect(screen.getByTestId('drive-truth')).toHaveTextContent('not approved');
    });
  });
});
