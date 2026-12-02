/** The energy ledger on the reference engine (DRV 13.49): the same books as the default engine, closed against closed forms and against MuJoCo per category. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { getReferencePhysicsEngine, setPhysicsEngine, setReferencePhysicsEngine } from '@core/dynamics/physicsEngine';
import type { CadDocument } from '@core/model/types';
import { createMujocoPhysics } from '@physics-mujoco/mujocoPhysics';
import { createReferencePhysics } from '@physics-reference/referencePhysics';
import { MAXON_SHEET, inertiaBench, loadPlan, noGravity, runSteps, seriesOf, spinner, SOURCE_A, type RunData } from './fixtures';

const before = getReferencePhysicsEngine();
beforeAll(async () => {
  setPhysicsEngine(await createMujocoPhysics());
  setReferencePhysicsEngine(createReferencePhysics());
});
afterAll(() => {
  setPhysicsEngine(null);
  setReferencePhysicsEngine(before);
});

const run = (doc: CadDocument, params: Record<string, unknown>, engine: 'default' | 'reference'): ReturnType<typeof execute> =>
  execute(doc, 'simulate_motion', { ...params, engine });
const dataOf = (result: ReturnType<typeof execute>): RunData => result.data as RunData;
const joules = (result: ReturnType<typeof execute>, element: string, kind?: string): number =>
  dataOf(result).ledger.entries.find((entry) => entry.element === element && (kind === undefined || entry.kind === kind))?.joules ??
  Number.NaN;
const kind = (result: ReturnType<typeof execute>, name: string): number =>
  dataOf(result)
    .ledger.entries.filter((entry) => entry.kind === name)
    .reduce((sum, entry) => sum + entry.joules, 0);

/** Both engines on one document: every ledger entry of the default engine is within `tolerance` x the largest |entry| of the reference one. */
function perCategory(doc: CadDocument, params: Record<string, unknown>, tolerance: number): { reference: ReturnType<typeof execute> } {
  const [a, b] = [run(doc, params, 'default'), run(doc, params, 'reference')];
  const [ea, eb] = [dataOf(a).ledger.entries, dataOf(b).ledger.entries];
  expect(eb.map((e) => `${e.element}/${e.kind}`)).toEqual(ea.map((e) => `${e.element}/${e.kind}`));
  const scale = Math.max(...eb.map((e) => Math.abs(e.joules)));
  const worst = Math.max(...ea.map((e, i) => Math.abs(e.joules - (eb[i]?.joules ?? Number.NaN)))) / scale;
  expect(worst).toBeLessThan(tolerance);
  return { reference: b };
}

describe('ledger of the reference engine', () => {
  it('(b) a dc motor on an inertia: the reference ledger closes (measured 1.2e-6, gate 1e-3) and agrees with MuJoCo per category', () => {
    const doc = inertiaBench(1.37e-3, { sheet: MAXON_SHEET }, [
      { command: 'set_motor_drive', params: { motor: 'm', mode: 'voltage', volts: 6 } },
    ]);
    const params = { duration: 0.5, timestep: 1e-3, sampleRate: 200, detail: 'drives', energy: true };
    const { reference } = perCategory(doc, params, 1e-9);
    expect(dataOf(reference).ledger.closureRelative).toBeLessThan(1e-5);
    expect(dataOf(reference).ledger.closure).toBe('pass');
    expect(dataOf(reference).warnings.some((w) => w.startsWith('DRV_REFERENCE_NO_LEDGER'))).toBe(false);
    expect(kind(reference, 'copper')).toBeGreaterThan(0);
  });

  it('(a) a damped joint with Coulomb friction: friction heat is F times the travel to rest, all books close, entries match MuJoCo', () => {
    const [inertia, omega0, force, damping] = [0.01, 10, 0.05, 0.02];
    const base = runSteps([
      ...spinner('s', inertia),
      noGravity,
      {
        command: 'set_joint_physics',
        params: {
          joint: 'j_s',
          friction: { model: 'stiction', staticNm: force, kineticNm: force, viscousNmsPerRad: damping, source: SOURCE_A },
        },
      },
    ]).doc;
    const dynamics = base.dynamics;
    const joint = dynamics?.joints['j_s'];
    if (dynamics === undefined || joint === undefined) throw new Error('no joint');
    const doc = { ...base, dynamics: { ...dynamics, joints: { ...dynamics.joints, j_s: { ...joint, initialVelocity: omega0 } } } };
    const params = { duration: 1.2, timestep: 1e-4, sampleRate: 2000, detail: 'series', energy: true };
    // closed form: omega(t) = (omega0 + F/c) e^{-c t / J} - F/c until it stops at t_s = (J/c) ln(1 + c omega0 / F)
    const stop = (inertia / damping) * Math.log(1 + (damping * omega0) / force);
    const travel = (inertia / damping) * (omega0 + force / damping) * (1 - force / (force + damping * omega0)) - (force / damping) * stop;
    const { reference } = perCategory(doc, params, 1e-6);
    const ledger = dataOf(reference).ledger;
    expect(joules(reference, 'friction:j_s', 'friction')).toBeCloseTo(force * travel, 4);
    const kinetic = 0.5 * inertia * omega0 * omega0;
    expect(-joules(reference, 'mechanism', 'kinetic')).toBeCloseTo(kinetic, 8);
    expect(ledger.dissipatedJ).toBeCloseTo(kinetic, 3);
    expect(ledger.closureRelative).toBeLessThan(1e-5);
  }, 120_000);

  it('(c) an end stop hit at 1 rad/s: the stop absorbs the kinetic energy the impact loses, restitution 0.57174 (closed form)', () => {
    const base = runSteps([
      ...spinner('s', 0.01),
      noGravity,
      { command: 'set_joint_physics', params: { joint: 'j_s', limits: { min: -5, max: 0.01, stiffness: 1000, dampingRatio: 0.2 } } },
    ]).doc;
    const dynamics = base.dynamics;
    const joint = dynamics?.joints['j_s'];
    if (dynamics === undefined || joint === undefined) throw new Error('no joint');
    const doc = { ...base, dynamics: { ...dynamics, joints: { ...dynamics.joints, j_s: { ...joint, initialVelocity: 1 } } } };
    const params = { duration: 0.2, timestep: 1e-5, sampleRate: 20000, detail: 'series', energy: true };
    const { reference } = perCategory(doc, params, 2e-3);
    const v = seriesOf(reference, 'jointVelocity', 'j_s');
    const exit = v[v.length - 1] ?? Number.NaN;
    const lost = 0.5 * 0.01 * (1 - exit * exit);
    expect(joules(reference, 'stop:j_s', 'stop')).toBeCloseTo(lost, 6);
    expect(Math.abs(-exit / 0.57174 - 1)).toBeLessThan(1e-5);
    expect(dataOf(reference).ledger.closureRelative).toBeLessThan(1e-5);
  }, 120_000);

  it('(d) a lead screw of efficiency < 1: the thread loss is booked, the books close, entries match MuJoCo', () => {
    const plan = loadPlan('drv_lead_screw');
    const last = plan[plan.length - 1];
    if (last === undefined) throw new Error('empty plan');
    const doc = runSteps(plan.slice(0, -1)).doc;
    const { reference } = perCategory(doc, last.params, 1e-6);
    expect(joules(reference, 'transmission:tr_screw', 'transmission_loss')).toBeGreaterThan(0);
    expect(dataOf(reference).ledger.closureRelative).toBeLessThan(1e-5);
  }, 120_000);
});
