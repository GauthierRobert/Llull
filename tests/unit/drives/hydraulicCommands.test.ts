/** add_hydraulic_cylinder / set_hydraulic_valve (PHY-23 DRV-V1): data, refusals, purity, deletion, persistence validation. */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { execute, getCommand } from '@core/commands/registry';
import { deserializeDocument, serializeDocument } from '@core/commands/persistence/serialization';
import { dynamicsProblems } from '@core/commands/persistence/dynamicsValidation';
import type { CadDocument } from '@core/model/types';
import { dynamicsOf } from '@dynamics/commands/bodies';
import { noGravity, runSteps, slider, spinner } from './fixtures';

const params = (extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  joint: 'j_p',
  boreMm: 50,
  rodDiameterMm: 22,
  strokeMm: 200,
  initialExtensionMm: 20,
  extendsAlong: 'positive',
  direction: 'extend',
  supplyPressurePa: 1e7,
  orificeAreaMm2: 2,
  dischargeCoefficient: 0.62,
  oilDensityKgM3: 850,
  bulkModulusPa: 1.2e9,
  deadVolumeCm3: 300,
  opening: 0.5,
  source: { name: 'test sheet', grade: 'B' },
  ...extra,
});
const openingProfile = (id: string, quantity = 'opening', unit = 'fraction'): { command: string; params: Record<string, unknown> } => ({
  command: 'add_motion_profile',
  params: { id, quantity, unit, start: 0, segments: [{ kind: 'move', law: 'linear', to: 1, duration: 1 }] },
});
const base = (): CadDocument =>
  runSteps([...slider('p', 10), ...spinner('r', 1e-3), noGravity, openingProfile('vo'), openingProfile('force_ramp', 'force', 'N')]).doc;

describe('add_hydraulic_cylinder', () => {
  it('stores the cylinder, reports its area, is pure and keeps the document order', () => {
    const doc = base();
    const before = JSON.stringify(doc);
    const result = execute(doc, 'add_hydraulic_cylinder', params({ id: 'hc' }));
    expect(JSON.stringify(doc)).toBe(before);
    expect(result.affected).toEqual(['hc']);
    expect(result.summary).toMatch(
      /'hc' on joint 'j_p' — extend through a 2 mm² valve \(valve opening 0.5\) from 10\.00 MPa, driven area 1963\.5 mm²/,
    );
    expect(dynamicsOf(result.document).hydraulicCylinders?.['hc']).toMatchObject({
      joint: 'j_p',
      direction: 'extend',
      valve: { opening: 0.5 },
      source: { name: 'test sheet', grade: 'B' },
    });
    expect(result.document.order).toEqual(doc.order);
  });

  it('a profile valve and a retract annulus: the stored valve names the profile, the summary the annulus area', () => {
    const result = execute(
      base(),
      'add_hydraulic_cylinder',
      params({ opening: undefined, valveProfile: 'vo', direction: 'retract', source: undefined }),
    );
    expect(result.affected).toHaveLength(1);
    expect(result.summary).toMatch(/valve profile 'vo'.*driven area 1583\.4 mm².*unsourced/);
    const stored = Object.values(dynamicsOf(result.document).hydraulicCylinders ?? {})[0];
    expect(stored?.valve).toEqual({ profile: 'vo' });
    expect(stored?.source).toBeUndefined();
  });

  it('refuses with a named code and leaves the document untouched', () => {
    const doc = base();
    const refused = (extra: Record<string, unknown>, text: RegExp): void => {
      const result = execute(doc, 'add_hydraulic_cylinder', params(extra));
      expect(result.summary).toMatch(text);
      expect(result.affected).toEqual([]);
      expect(result.document).toBe(doc);
    };
    refused({ joint: 'ghost' }, /HYD_JOINT_INVALID — joint 'ghost' not found/);
    refused({ joint: 'j_r' }, /HYD_JOINT_INVALID — joint 'j_r' is revolute/);
    refused({ rodDiameterMm: 50 }, /HYD_GEOMETRY_INVALID — the rod \(50 mm\) is not smaller than the bore/);
    refused({ initialExtensionMm: 250 }, /HYD_GEOMETRY_INVALID — initialExtensionMm 250 is beyond the 200 mm stroke/);
    refused({ opening: undefined }, /HYD_PROFILE_INVALID — give exactly one of/);
    refused({ valveProfile: 'vo' }, /HYD_PROFILE_INVALID — give exactly one of/);
    refused({ opening: undefined, valveProfile: 'ghost' }, /HYD_PROFILE_INVALID — valve profile 'ghost' not found/);
    refused({ opening: undefined, valveProfile: 'force_ramp' }, /HYD_PROFILE_INVALID — valve profile 'force_ramp' is a force profile/);
    refused({ dischargeCoefficient: 1.5 }, /invalid params/);
    refused({ bulkModulusPa: undefined }, /invalid params/);
    refused({ opening: 0 }, /invalid params/);
  });

  it('refuses a taken id', () => {
    const doc = execute(base(), 'add_hydraulic_cylinder', params({ id: 'hc' })).document;
    const again = execute(doc, 'add_hydraulic_cylinder', params({ id: 'hc' }));
    expect(again.summary).toMatch(/id 'hc' is already used/);
    expect(again.document).toBe(doc);
    expect(execute(doc, 'add_hydraulic_cylinder', params({ id: 'j_p' })).affected).toEqual([]);
  });
});

describe('set_hydraulic_valve', () => {
  const withCylinder = (): CadDocument => execute(base(), 'add_hydraulic_cylinder', params({ id: 'hc' })).document;

  it('swaps a constant opening for a profile and back', () => {
    const profiled = execute(withCylinder(), 'set_hydraulic_valve', { cylinder: 'hc', valveProfile: 'vo' });
    expect(profiled.affected).toEqual(['hc']);
    expect(dynamicsOf(profiled.document).hydraulicCylinders?.['hc']?.valve).toEqual({ profile: 'vo' });
    const constant = execute(profiled.document, 'set_hydraulic_valve', { cylinder: 'hc', opening: 0.25 });
    expect(dynamicsOf(constant.document).hydraulicCylinders?.['hc']?.valve).toEqual({ opening: 0.25 });
    expect(constant.summary).toMatch(/valve opening 0.25/);
  });

  it('refuses an unknown cylinder, both or neither valve and a wrong profile', () => {
    const doc = withCylinder();
    for (const [input, text] of [
      [{ cylinder: 'ghost', opening: 1 }, /hydraulic cylinder 'ghost' not found/],
      [{ cylinder: 'hc' }, /give exactly one/],
      [{ cylinder: 'hc', opening: 1, valveProfile: 'vo' }, /give exactly one/],
      [{ cylinder: 'hc', valveProfile: 'force_ramp' }, /HYD_PROFILE_INVALID/],
      [{ cylinder: 'hc', valveProfile: 'ghost' }, /not found/],
    ] as const) {
      const result = execute(doc, 'set_hydraulic_valve', input);
      expect(result.summary).toMatch(text);
      expect(result.document).toBe(doc);
      expect(result.affected).toEqual([]);
    }
  });
});

describe('deletion, persistence and inspection', () => {
  const withCylinder = (valveProfile?: string): CadDocument =>
    execute(
      base(),
      'add_hydraulic_cylinder',
      params({ id: 'hc', ...(valveProfile === undefined ? {} : { opening: undefined, valveProfile }) }),
    ).document;

  it('delete_dynamics_item removes a cylinder, and the joint takes it along; a valve profile in use is refused', () => {
    const removed = execute(withCylinder(), 'delete_dynamics_item', { id: 'hc' });
    expect(dynamicsOf(removed.document).hydraulicCylinders).toEqual({});
    const withJointGone = execute(withCylinder(), 'delete_dynamics_item', { id: 'b_p' });
    expect(dynamicsOf(withJointGone.document).hydraulicCylinders).toEqual({});
    expect(withJointGone.summary).toMatch(/dependent record/);
    const guarded = withCylinder('vo');
    const refused = execute(guarded, 'delete_dynamics_item', { id: 'vo' });
    expect(refused.summary).toMatch(/valve command of hydraulic cylinder\(s\) 'hc'/);
    expect(refused.document).toBe(guarded);
  });

  it('the cylinder shares the dynamics id space and inspect_dynamics lists it', () => {
    const doc = withCylinder();
    expect(
      execute(doc, 'add_motion_profile', { id: 'hc', quantity: 'force', unit: 'N', segments: [{ kind: 'dwell', duration: 1 }] }).affected,
    ).toEqual([]);
    const inspected = execute(doc, 'inspect_dynamics', {}).data as { hydraulicCylinders: Record<string, unknown> };
    expect(Object.keys(inspected.hydraulicCylinders)).toEqual(['hc']);
  });

  it('survives a save and load, and a hostile file is named', () => {
    const doc = withCylinder('vo');
    const text = serializeDocument(doc);
    expect(dynamicsOf(deserializeDocument(text)).hydraulicCylinders?.['hc']?.valve).toEqual({ profile: 'vo' });
    type Dynamics = Record<string, Record<string, Record<string, unknown>>>;
    const rawDynamics = (): Dynamics => (JSON.parse(text) as { document: { dynamics: Dynamics } }).document.dynamics;
    const problems = (mutate: (cylinder: Record<string, unknown>) => void): string => {
      const dynamics = rawDynamics();
      mutate(dynamics['hydraulicCylinders']?.['hc'] ?? {});
      return dynamicsProblems(dynamics).join(' | ');
    };
    expect(dynamicsProblems(rawDynamics())).toEqual([]);
    expect(problems((c) => void (c['boreMm'] = 0))).toMatch(/hydraulicCylinders\['hc'\]: boreMm must be a finite number > 0/);
    expect(problems((c) => void (c['rodDiameterMm'] = 80))).toMatch(/rodDiameterMm must be smaller than boreMm/);
    expect(problems((c) => void (c['joint'] = 'j_r'))).toMatch(/joint 'j_r' is not a prismatic joint/);
    expect(problems((c) => void (c['valve'] = { profile: 'force_ramp' }))).toMatch(/is not an opening profile/);
    expect(problems((c) => void (c['valve'] = { profile: 'ghost' }))).toMatch(/valve profile 'ghost' does not exist/);
    expect(problems((c) => void (c['valve'] = { opening: 3 }))).toMatch(/valve.opening must be in \(0, 1\]/);
    expect(problems((c) => void (c['valve'] = {}))).toMatch(/exactly one of profile and opening/);
    expect(problems((c) => void (c['extendsAlong'] = 'up'))).toMatch(/extendsAlong/);
    expect(problems((c) => void (c['initialExtensionMm'] = 999))).toMatch(/initialExtensionMm must be in 0..strokeMm/);
    expect(problems((c) => void (c['dischargeCoefficient'] = 2))).toMatch(/dischargeCoefficient/);
    expect(problems((c) => void (c['source'] = { name: 1, grade: 'Z' }))).toMatch(/source must be/);
  });
});

describe('every tool the hydraulic texts name is a registered command', () => {
  const TOOL = /\b(?:add|set|size|simulate|check|delete|inspect|list|plot|evaluate)_[a-z_]+\b/g;
  const namedIn = (text: string): string[] => [...new Set(text.match(TOOL) ?? [])];

  it('descriptions, remediations, run warnings and refusals', () => {
    const texts: string[] = [];
    for (const name of ['add_hydraulic_cylinder', 'set_hydraulic_valve']) texts.push(getCommand(name)?.description ?? '');
    const doc = base();
    for (const extra of [{ joint: 'ghost' }, { rodDiameterMm: 50 }, { opening: undefined }]) {
      const result = execute(doc, 'add_hydraulic_cylinder', params(extra));
      texts.push(result.summary, JSON.stringify(result.error ?? ''));
    }
    const source = readFileSync('packages/domain-dynamics/src/sim/hydraulic/report.ts', 'utf8');
    texts.push(source);
    const named = texts.flatMap(namedIn);
    expect(named.length).toBeGreaterThan(3);
    expect([...new Set(named)].filter((name) => getCommand(name) === undefined)).toEqual([]);
  });
});
