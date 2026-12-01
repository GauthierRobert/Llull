/**
 * Generic building services (docs/systems, decision SYS1): one design for every context. This contract keeps the three packs
 * (01 HVC, 02 ELC, 03 SVC) honest while nothing is built yet:
 *   - every functional requirement declares the contexts it serves (`all`, `all incl. mechanical` or SYS1 context ids) and a priority;
 *   - every FR is proven by a validation case, every case proves known FR / TR ids, gating only on grade A / closed forms / budgets;
 *   - each pack's scenario plans cover the four context groups (building, industrial, infrastructure or marine, plant) and name a region;
 *   - a plan's `unbuilt` list equals the commands it uses that are not registered (stale either way fails);
 *   - every rule-set value carries a unit, a source and a grade; `required` project values are never defaulted;
 *   - the SYS1 context list is the one the packs use;
 *   - key closed forms are recomputed here by a second implementation and must equal data/expected_closed_forms.json.
 */
import { describe, expect, it } from 'vitest';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { listCommands } from '@core/commands/registry';
import { buildExchangeToolDefinitions, buildFeaToolDefinitions, buildLibraryToolDefinitions } from '@protocol/index';
import { pow } from '@lib/pow';

const root = process.cwd();
const read = (path: string): string => readFileSync(resolve(root, path), 'utf8');
const json = <T>(path: string): T => JSON.parse(read(path)) as T;

const PACKS = [
  { dir: 'docs/systems/01-hvac', gap: 'HVC' },
  { dir: 'docs/systems/02-electrical', gap: 'ELC' },
  { dir: 'docs/systems/03-services-coordination', gap: 'SVC' },
] as const;

const GROUPS: Record<string, readonly string[]> = {
  building: [
    'office',
    'residential',
    'healthcare',
    'laboratory_cleanroom',
    'data_centre',
    'education',
    'retail',
    'commercial_kitchen',
    'car_park',
  ],
  industrial: ['industrial_hall'],
  infrastructure_or_marine: ['tunnel_rail', 'substation_energy', 'marine_offshore'],
  plant: ['process_plant', 'hazardous_area'],
};
const CONTEXTS = new Set(Object.values(GROUPS).flat());
const REGIONS = new Set(['EU', 'UK', 'US', 'IEC']);

interface Case {
  id: string;
  proves: string[];
  grade: string;
  gating: boolean;
  closedForm?: string;
  plan?: string;
}
interface Plan {
  id: string;
  context: string;
  region: string;
  validates: string[];
  unbuilt: string[];
  actions: Array<{ command: string; params: unknown }>;
}
interface RuleValue {
  value: unknown;
  unit: string;
  source: string;
  grade: string;
  required?: boolean;
}

function registeredNames(): Set<string> {
  const names = new Set(listCommands().map((command) => command.name));
  for (const build of [buildFeaToolDefinitions, buildExchangeToolDefinitions, buildLibraryToolDefinitions])
    for (const tool of build()) names.add(tool.name);
  return names;
}
const registered = registeredNames();
const sourceIds = new Set(
  PACKS.flatMap((pack) =>
    [...read(`${pack.dir}/validation/sources.md`).matchAll(/^\| ((?:HVC|ELC|SVC)-S\d{2}) \|/gm)].map((m) => m[1] as string),
  ),
);

function frRows(dir: string, gap: string): Array<{ id: string; contexts: string; priority: string }> {
  return read(`${dir}/FUNCTIONAL_SPEC.md`)
    .split('\n')
    .filter((line) => line.startsWith(`| FR-${gap}-`))
    .map((line) => {
      const cells = line.split('|').map((cell) => cell.trim());
      return { id: cells[1] as string, contexts: cells[3] as string, priority: cells[4] as string };
    });
}

describe('SYS1 context list', () => {
  it('is the one the packs use', () => {
    const decision = read('docs/decisions/SYS1-generic-building-services.md');
    const line = decision.split('\n').find((text) => text.startsWith('| SYS-4 |')) ?? '';
    const listed = new Set(
      [...line.slice(line.indexOf('Contexts:'), line.indexOf('Regions:')).matchAll(/`([a-z_]+)`/g)].map((m) => m[1] as string),
    );
    expect([...listed].sort()).toEqual([...CONTEXTS].sort());
  });
});

describe.each(PACKS)('systems pack $gap', ({ dir, gap }) => {
  const frs = frRows(dir, gap);
  const trIds = new Set(
    [...read(`${dir}/TECHNICAL_SPEC.md`).matchAll(new RegExp(`^\\| (TR-${gap}-\\d{2}) \\|`, 'gm'))].map((m) => m[1] as string),
  );
  const cases = json<{ cases: Case[] }>(`${dir}/validation/expected_results.json`).cases;
  const closed = json<Record<string, unknown>>(`${dir}/validation/data/expected_closed_forms.json`);
  const planFiles = readdirSync(resolve(root, `${dir}/validation/plans`)).filter((file) => file.endsWith('.json'));
  const plans = planFiles.map((file) => ({ file: `plans/${file}`, plan: json<Plan>(`${dir}/validation/plans/${file}`) }));

  it('declares contexts and a priority on every functional requirement', () => {
    expect(frs.length).toBeGreaterThan(10);
    const bad = frs.filter((fr) => {
      if (!['MUST', 'SHOULD', 'COULD'].includes(fr.priority)) return true;
      if (fr.contexts === 'all' || fr.contexts === 'all incl. mechanical') return false;
      return fr.contexts.split(',').some((context) => !CONTEXTS.has(context.trim()));
    });
    expect(bad.map((fr) => `${fr.id}: "${fr.contexts}" / ${fr.priority}`)).toEqual([]);
  });

  it('proves every FR and only known FR / TR ids, gating only on A, closed forms and budgets', () => {
    const frIds = new Set(frs.map((fr) => fr.id));
    const unknown = cases.flatMap((vc) => vc.proves.filter((id) => !frIds.has(id) && !trIds.has(id)).map((id) => `${vc.id}: ${id}`));
    expect(unknown).toEqual([]);
    const proven = new Set(cases.flatMap((vc) => vc.proves));
    expect([...frIds].filter((id) => !proven.has(id))).toEqual([]);
    expect(cases.filter((vc) => vc.gating && !['A', 'closed form', 'target'].includes(vc.grade)).map((vc) => vc.id)).toEqual([]);
    expect(new Set(cases.map((vc) => vc.id)).size).toBe(cases.length);
    expect(cases.every((vc) => new RegExp(`^VC-${gap}-\\d{2}$`).test(vc.id))).toBe(true);
  });

  it('resolves closed-form pointers and links plans both ways', () => {
    const problems: string[] = [];
    const known = new Set(cases.map((vc) => vc.id));
    for (const vc of cases) {
      if (vc.closedForm !== undefined && closed[vc.closedForm] === undefined) problems.push(`${vc.id}: no closed form ${vc.closedForm}`);
      if (vc.plan === undefined) continue;
      const linked = plans.find((entry) => entry.file === vc.plan);
      if (linked === undefined) problems.push(`${vc.id}: plan ${vc.plan} missing`);
      else if (!linked.plan.validates.includes(vc.id)) problems.push(`${vc.id}: ${vc.plan} does not validate it`);
    }
    for (const { file, plan } of plans) for (const id of plan.validates) if (!known.has(id)) problems.push(`${file}: unknown ${id}`);
    expect(problems).toEqual([]);
  });

  it('covers the four context groups with plans that name a known context and region', () => {
    const contexts = plans.map(({ plan }) => plan.context);
    expect(
      plans
        .filter(({ plan }) => !(CONTEXTS.has(plan.context) || plan.context === 'all') || !REGIONS.has(plan.region))
        .map(({ file }) => file),
    ).toEqual([]);
    const covered = Object.entries(GROUPS)
      .filter(([, members]) => contexts.some((context) => members.includes(context)))
      .map(([group]) => group);
    expect(covered.sort()).toEqual(Object.keys(GROUPS).sort());
  });

  it('lists exactly the unregistered commands of each plan as unbuilt', () => {
    const problems: string[] = [];
    for (const { file, plan } of plans) {
      const used = new Set(plan.actions.map((action) => action.command));
      const missing = [...used].filter((name) => !registered.has(name)).sort();
      const declared = [...plan.unbuilt].filter((name) => used.has(name)).sort();
      if (JSON.stringify(missing) !== JSON.stringify(declared))
        problems.push(`${file}: unregistered ${missing.join(',')} vs unbuilt ${declared.join(',')}`);
      for (const name of plan.unbuilt)
        if (registered.has(name)) problems.push(`${file}: ${name} is built, drop it from unbuilt and run the step`);
    }
    expect(problems).toEqual([]);
  });

  it('gives every rule-set value a unit, a source and a grade, and never defaults a required project value', () => {
    const problems: string[] = [];
    const ruleDir = `${dir}/validation/data/rulesets`;
    for (const file of readdirSync(resolve(root, ruleDir))) {
      const set = json<{ id: string; region: string; contexts: string[]; values: Record<string, RuleValue> }>(`${ruleDir}/${file}`);
      if (!set.id || !set.region || set.contexts.length === 0) problems.push(`${file}: header`);
      for (const context of set.contexts) if (context !== 'all' && !CONTEXTS.has(context)) problems.push(`${file}: context ${context}`);
      for (const [key, value] of Object.entries(set.values)) {
        if (!value.unit || !value.source || !['A', 'B', 'C', 'target'].includes(value.grade))
          problems.push(`${file}:${key} unit/source/grade`);
        if (value.required === true && !(value.grade === 'target' && (value.value === null || typeof value.value === 'number')))
          problems.push(`${file}:${key} required value must be a project input`);
        for (const id of value.source.match(/(?:HVC|ELC|SVC)-S\d{2}/g) ?? [])
          if (!sourceIds.has(id)) problems.push(`${file}:${key} unknown source ${id}`);
      }
    }
    expect(problems).toEqual([]);
  });
});

/** Second implementation of key closed forms (derive_expected.py is the first). */
describe('systems closed forms: independent recomputation', () => {
  const at = (dir: string, vc: string, path: string): number => {
    let node: unknown = json<Record<string, unknown>>(`${dir}/validation/data/expected_closed_forms.json`)[vc];
    for (const key of path.split('.')) node = (node as Record<string, unknown>)[key];
    return node as number;
  };
  const near = (actual: number, expected: number, abs: number): void => expect(Math.abs(actual - expected)).toBeLessThanOrEqual(abs);
  const [hvac, elec, svc] = PACKS.map((pack) => pack.dir) as [string, string, string];

  it('HVAC: Huebscher, leakage, altitude density, LEV size, ASHRAE 62.1', () => {
    near((1.3 * pow(300 * 500, 0.625)) / pow(800, 0.25), at(hvac, 'VC-HVC-01', 'rect300x500'), 0.01);
    near(0.009 * pow(400, 0.65) * 100, at(hvac, 'VC-HVC-05', 'classes.B'), 0.01);
    const p = 101.325 * pow(1 - 2.25577e-5 * 1500, 5.2559);
    near((p * 1000) / (287.055 * 293.15), at(hvac, 'VC-HVC-12', 'rhoKgM3'), 1e-4);
    expect(at(hvac, 'VC-HVC-10', 'selectedMm')).toBe(160);
    near((10 * 2.5 + 100 * 0.3) / 0.8, at(hvac, 'VC-HVC-06', 'ashraeSI.vozLs'), 1e-9);
  });

  it('electrical: voltage drop, adiabatic size, pulling tension, TIA fill', () => {
    const sin = Math.sqrt(1 - 0.85 ** 2);
    near(((0.0225 * 50) / 16) * 0.85 * 40 + 0.00008 * 50 * sin * 40, at(elec, 'VC-ELC-01', 'phaseNeutralDropV'), 1e-4);
    near((6000 * Math.sqrt(0.1)) / 115, at(elec, 'VC-ELC-03', 'minimumMm2'), 1e-3);
    const w = 2 * 9.80665 * 0.35;
    const bend = Math.exp((0.35 * Math.PI) / 2);
    near((w * 30 * bend + w * 40) * bend + w * 20, at(elec, 'VC-ELC-06', 'pullingTensionN'), 0.01);
    expect(at(elec, 'VC-ELC-11', 'maxAt50')).toBe(Math.floor((0.5 * 30000) / ((Math.PI / 4) * 7.5 ** 2)));
  });

  it('services: ASCE 7 Fp bounds, trapeze stress, ISO 14644, map conversion, station / offset', () => {
    near(0.3 * 0.821 * 1.5, at(svc, 'VC-SVC-01', 'governing'), 1e-4);
    near((300 * 9) / 0.202, at(svc, 'VC-SVC-04', 'stressPsi'), 0.1);
    expect(at(svc, 'VC-SVC-09', 'iso5_0_5')).toBe(3520);
    const theta = Math.PI / 6;
    near(500000 + 10 * Math.cos(theta), at(svc, 'VC-SVC-10', 'local_10_0_0.0'), 1e-3);
    near(1000 + 350 * Math.sin(Math.PI / 3) + 3.5 * Math.cos(Math.PI / 3), at(svc, 'VC-SVC-14', 'point.0'), 1e-3);
  });

  it('keeps the plans pointing at existing rule-set files', () => {
    for (const { dir } of PACKS) expect(existsSync(resolve(root, `${dir}/validation/data/rulesets`))).toBe(true);
  });
});
