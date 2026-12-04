/**
 * Plant 12 S3P (Smart 3D parity) validation layer. The gap evaluation lives in docs/plant/12-smart3d-parity/validation/data/parity_matrix.json;
 * this gate keeps it true as the code moves:
 *   - every llull command or test cited as evidence of a `full` / `partial` row exists (registry, CLI tools, files on disk);
 *   - every command a row plans to add (`closes.commands`) is NOT registered yet: once built, the row must be re-graded (no silent rot);
 *   - every open row names the FR-S3P ids that close it, and every FR / TR / VC / source id cited resolves in the pack;
 *   - every FR of FUNCTIONAL_SPEC is proven by at least one VC, every VC plan exists and points back at its VCs;
 *   - the closed-form expected values (derive_expected.py -> expected_closed_forms.json) are recomputed here by a second, independent
 *     implementation and must agree;
 *   - PARITY_MATRIX.md is rendered from the JSON and must be up to date.
 *
 *   UPDATE_S3P_MATRIX=1 npx vitest run tests/unit/plant/parity/smart3dParity.test.ts   # rewrite PARITY_MATRIX.md
 */
import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { listCommands } from '@core/commands/registry';
import { buildExchangeToolDefinitions, buildFeaToolDefinitions, buildLibraryToolDefinitions } from '@protocol/index';
import { toolsetOf } from '@protocol/toolsets';
import { pow } from '@lib/pow';

type Status = 'full' | 'partial' | 'absent' | 'out_of_scope';
interface Row {
  id: string;
  module: string;
  capability: string;
  s3d: string;
  sources: string[];
  grade: 'A' | 'B' | 'C';
  llull: Status;
  evidence: { commands?: string[]; tests?: string[]; files?: string[] };
  /** Sub-capabilities the Smart 3D text names that the row claims in full: each must appear in a cited command description or a cited test title. */
  claims?: string[];
  gap: string | null;
  closes?: { fr: string[]; commands?: string[] };
  priority: 'MUST' | 'SHOULD' | 'COULD' | 'WONT';
  rationale?: string;
}
interface Matrix {
  pack: string;
  baselineDate: string;
  modules: Array<{ id: string; name: string; s3dTask: string }>;
  rows: Row[];
}
interface Case {
  id: string;
  proves: string[];
  plan?: string;
  closedForm?: string;
  grade: string;
  gating: boolean;
}
type ClosedForms = Record<string, Record<string, Record<string, unknown>>>;

const root = process.cwd();
const PACK = 'docs/plant/12-smart3d-parity';
const read = (path: string): string => readFileSync(resolve(root, path), 'utf8');
const matrix = JSON.parse(read(`${PACK}/validation/data/parity_matrix.json`)) as Matrix;
const cases = (JSON.parse(read(`${PACK}/validation/expected_results.json`)) as { cases: Case[] }).cases;
const closed = JSON.parse(read(`${PACK}/validation/data/expected_closed_forms.json`)) as ClosedForms;
const functional = read(`${PACK}/FUNCTIONAL_SPEC.md`);
const technical = read(`${PACK}/TECHNICAL_SPEC.md`);
const sourceIds = new Set(
  [...read(`${PACK}/validation/sources.md`).matchAll(/^\| ([A-Z][A-Za-z0-9-]{0,15}) \|/gm)].map((m) => m[1] as string),
);
const frIds = new Set([...functional.matchAll(/^\| (FR-S3P-\d{2}) \|/gm)].map((m) => m[1] as string));
/** Generic requirements of docs/systems (decision SYS1) that delegated rows close with. */
const systemsFrIds = new Set(
  ['01-hvac', '02-electrical', '03-services-coordination'].flatMap((pack) =>
    [...read(`docs/systems/${pack}/FUNCTIONAL_SPEC.md`).matchAll(/^\| (FR-(?:HVC|ELC|SVC)-\d{2}) \|/gm)].map((m) => m[1] as string),
  ),
);
const trIds = new Set([...technical.matchAll(/^\| (TR-S3P-\d{2}) \|/gm)].map((m) => m[1] as string));

function registeredNames(): Set<string> {
  const names = new Set(listCommands().map((command) => command.name));
  for (const build of [buildFeaToolDefinitions, buildExchangeToolDefinitions, buildLibraryToolDefinitions]) {
    for (const tool of build()) names.add(tool.name);
  }
  return names;
}
const registered = registeredNames();

function commandDescriptions(): Map<string, string> {
  const descriptions = new Map(listCommands().map((command) => [command.name, command.description]));
  for (const build of [buildFeaToolDefinitions, buildExchangeToolDefinitions, buildLibraryToolDefinitions])
    for (const tool of build()) descriptions.set(tool.name, (tool as { description?: string }).description ?? '');
  return descriptions;
}

/** Titles of the describe / it / test blocks of a test file (what a reader sees in the report). */
function testTitles(path: string): string[] {
  const text = readFileSync(resolve(root, path), 'utf8');
  return [...text.matchAll(/\b(?:describe|it|test)(?:\.\w+)?\s*\(\s*(['"`])((?:\\.|(?!\1)[^\\])*)\1/g)].map((match) => match[2] as string);
}

/**
 * Toolsets a module's evidence commands may belong to: the module's own discipline plus the cross-cutting ones its rows really use (model, coordination, review, data, drawings).
 * A command of a foreign discipline (a sheet-metal command under a piping row) is not evidence of the row.
 */
/** Rows whose over-claim the audit found: each must carry `claims`. */
const AUDIT_ROWS = [
  'S3P-ELE-02',
  'S3P-CPY-04',
  'S3P-CPY-05',
  'S3P-HSP-02',
  'S3P-SPC-03',
  'S3P-STR-01',
  'S3P-STR-05',
  'S3P-STR-06',
  'S3P-STR-17',
  'S3P-PIP-12',
  'S3P-MDL-05',
];

/** Whether `text` names `claim` as whole words (a plural s is fine, underscores read as spaces) without a negation right before it ("no duct bank", "without grout"). */
function names(text: string, claim: string): boolean {
  const flat = text.toLowerCase().replaceAll('_', ' ');
  const escaped = claim
    .toLowerCase()
    .replaceAll('_', ' ')
    .replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const hit = new RegExp(`\\b${escaped}(?:s|es)?\\b`, 'g');
  for (const match of flat.matchAll(hit)) {
    const before = flat.slice(Math.max(0, match.index - 24), match.index);
    if (!/\b(?:no|not|without|lacks?|missing|never|none)\s+(?:\w+\s+){0,2}$/.test(before)) return true;
  }
  return false;
}

const COMMON_TOOLSETS = ['core', '2d', '3d', 'measure', 'parametric', 'building', 'coordination', 'review', 'plant_data'];
const MODULE_TOOLSETS: Readonly<Record<string, readonly string[]>> = {
  PIP: ['piping', 'plant_equipment', 'pid', 'pipestress', 'supports', 'scan', 'plant_interop', 'spaces'],
  HSP: ['supports', 'piping', 'pipestress', 'plant_structures'],
  EQP: ['plant_equipment', 'piping', 'pid', 'hvac', 'electrical', 'plant_structures', 'plant_interop'],
  STR: ['plant_structures', 'plant_interop'],
  HVA: ['hvac', 'plant_equipment', 'piping'],
  ELE: ['electrical', 'plant_equipment'],
  SPC: ['spaces', 'plant_structures'],
  CRD: ['coordinates', 'piping', 'hvac', 'electrical', 'plant_equipment', 'spaces'],
  REF: ['piping', 'pid', 'plant_equipment', 'plant_interop'],
  MDL: ['piping', 'plant_equipment', 'pid', 'plant_structures', 'hvac', 'electrical', 'supports'],
  ICK: ['scan', 'spaces'],
  DRW: ['drawings', 'piping', 'plant_structures', 'pid', 'hvac', 'electrical', 'plant_interop'],
  CPY: ['spaces', 'drawings'],
  INT: ['pid', 'piping', 'pipestress', 'electrical', 'hvac', 'plant_interop', 'exchange', 'drawings'],
  PRJ: ['drawings', 'exchange', 'plant_interop', 'piping'],
  CIV: ['civil', 'plant_equipment', 'plant_structures', 'piping'],
};
const SCORE: Record<Status, number> = { full: 1, partial: 0.5, absent: 0, out_of_scope: 0 };

/** Per-module parity score: full = 1, partial = 0.5, absent = 0 over the in-scope rows. */
function scores(): Array<{
  id: string;
  name: string;
  inScope: number;
  full: number;
  partial: number;
  absent: number;
  out: number;
  score: number;
}> {
  return matrix.modules.map((module) => {
    const rows = matrix.rows.filter((row) => row.module === module.id);
    const count = (status: Status): number => rows.filter((row) => row.llull === status).length;
    const inScope = rows.length - count('out_of_scope');
    const total = rows.reduce((sum, row) => sum + SCORE[row.llull], 0);
    const score = inScope === 0 ? 0 : Math.round((100 * total) / inScope);
    return {
      id: module.id,
      name: module.name,
      inScope,
      full: count('full'),
      partial: count('partial'),
      absent: count('absent'),
      out: count('out_of_scope'),
      score,
    };
  });
}

const cell = (text: string): string => text.replaceAll('|', '/').replaceAll('\n', ' ');

function render(): string {
  const table = scores();
  const inScope = table.reduce((sum, module) => sum + module.inScope, 0);
  const weighted = matrix.rows.reduce((sum, row) => sum + SCORE[row.llull], 0);
  const overall = Math.round((100 * weighted) / inScope);
  const lines = [
    '# Smart 3D parity matrix (rendered)',
    '',
    `Rendered from \`validation/data/parity_matrix.json\` by \`tests/unit/plant/parity/smart3dParity.test.ts\` (baseline ${matrix.baselineDate}).`,
    'Regenerate with `UPDATE_S3P_MATRIX=1 npx vitest run tests/unit/plant/parity/smart3dParity.test.ts`. Do not edit by hand.',
    '',
    `**${matrix.rows.length} capabilities, ${inScope} in scope. Parity score ${overall} %** (full = 1, partial = 0.5, absent = 0; out of scope excluded).`,
    '',
    '| Module | S3D task | In scope | Full | Partial | Absent | Out of scope | Score |',
    '| ------ | -------- | -------- | ---- | ------- | ------ | ------------ | ----- |',
    ...table.map((m) => {
      const task = matrix.modules.find((module) => module.id === m.id)?.s3dTask ?? '';
      return `| ${m.id} ${m.name} | ${cell(task)} | ${m.inScope} | ${m.full} | ${m.partial} | ${m.absent} | ${m.out} | ${m.score} % |`;
    }),
    '',
    '| Id | Capability | Smart 3D | Src (grade) | llull | Evidence | Gap | Closed by | Priority |',
    '| -- | ---------- | -------- | ----------- | ----- | -------- | --- | --------- | -------- |',
    ...matrix.rows.map((row) => {
      const evidence = [
        ...(row.evidence.commands ?? []).map((name) => `\`${name}\``),
        ...(row.evidence.tests ?? []).map((test) => `\`${test.replace('tests/unit/', '')}\``),
      ];
      const closes =
        row.closes === undefined ? '—' : [...row.closes.fr, ...(row.closes.commands ?? []).map((name) => `\`${name}\``)].join(', ');
      const gap = row.llull === 'out_of_scope' ? `out of scope: ${row.rationale ?? ''}` : (row.gap ?? '—');
      return `| ${row.id} | ${cell(row.capability)} | ${cell(row.s3d)} | ${row.sources.join(', ')} (${row.grade}) | ${row.llull} | ${evidence.join(', ') || '—'} | ${cell(gap)} | ${closes} | ${row.priority} |`;
    }),
    '',
  ];
  return lines.join('\n');
}

describe('S3P parity matrix: shape and ids', () => {
  it('has unique, well-formed row ids on known modules', () => {
    const ids = matrix.rows.map((row) => row.id);
    expect(new Set(ids).size).toBe(ids.length);
    const modules = new Set(matrix.modules.map((module) => module.id));
    const bad = matrix.rows.filter(
      (row) => !/^S3P-[A-Z]{3}-\d{2}$/.test(row.id) || !modules.has(row.module) || !row.id.startsWith(`S3P-${row.module}-`),
    );
    expect(bad.map((row) => row.id)).toEqual([]);
    expect(matrix.rows.length).toBeGreaterThanOrEqual(100);
  });

  it('cites only sources listed in sources.md', () => {
    const unknown = matrix.rows.flatMap((row) => row.sources.filter((id) => !sourceIds.has(id)).map((id) => `${row.id}: ${id}`));
    expect(sourceIds.size).toBeGreaterThan(20);
    expect(unknown).toEqual([]);
    expect(matrix.rows.filter((row) => row.sources.length === 0).map((row) => row.id)).toEqual([]);
  });
});

describe('S3P parity matrix: evidence is real', () => {
  it('backs every full / partial row with registered commands or existing tests', () => {
    const problems: string[] = [];
    for (const row of matrix.rows) {
      const { commands = [], tests = [], files = [] } = row.evidence;
      if ((row.llull === 'full' || row.llull === 'partial') && commands.length + tests.length === 0)
        problems.push(`${row.id}: no evidence`);
      for (const name of commands) if (!registered.has(name)) problems.push(`${row.id}: command ${name} is not registered`);
      for (const path of [...tests, ...files]) if (!existsSync(resolve(root, path))) problems.push(`${row.id}: ${path} does not exist`);
    }
    expect(problems).toEqual([]);
  });

  it('cites test FILES, never a directory', () => {
    const directories = matrix.rows.flatMap((row) =>
      (row.evidence.tests ?? [])
        .filter((path) => existsSync(resolve(root, path)) && !statSync(resolve(root, path)).isFile())
        .map((path) => `${row.id}: ${path}`),
    );
    expect(directories).toEqual([]);
  });

  it('cites only commands of the row module family (a foreign discipline is not evidence) and only commands a toolset lists', () => {
    const foreign = matrix.rows.flatMap((row) => {
      const allowed = new Set([...COMMON_TOOLSETS, ...(MODULE_TOOLSETS[row.module] ?? [])]);
      return (row.evidence.commands ?? []).flatMap((name) => {
        const toolset = toolsetOf(name);
        if (toolset === undefined) return [`${row.id}: ${name} is in no toolset`];
        return allowed.has(toolset) ? [] : [`${row.id} (${row.module}): ${name} is toolset ${toolset}`];
      });
    });
    expect(foreign).toEqual([]);
  });

  it('every row this audit closed lists the sub-capabilities it claims', () => {
    const withoutClaims = AUDIT_ROWS.filter((id) => (matrix.rows.find((row) => row.id === id)?.claims ?? []).length === 0);
    expect(withoutClaims).toEqual([]);
  });

  it('a full row proves each claim: named (not negated, whole words) in a cited test title, and in a cited command description or a title', () => {
    const descriptions = commandDescriptions();
    const missing = matrix.rows.flatMap((row) => {
      if (row.llull !== 'full' || row.claims === undefined) return [];
      const titles = (row.evidence.tests ?? []).flatMap((path) => (existsSync(resolve(root, path)) ? testTitles(path) : []));
      const texts = (row.evidence.commands ?? []).map((name) => descriptions.get(name) ?? '');
      return row.claims.flatMap((claim) => {
        const inTitle = titles.some((title) => names(title, claim));
        const anywhere = inTitle || texts.some((text) => names(text, claim));
        return inTitle && anywhere
          ? []
          : [`${row.id}: "${claim}" is ${anywhere ? 'in no cited test title' : 'named in no cited command description or test title'}`];
      });
    });
    expect(missing).toEqual([]);
  });

  it('re-grades a row as soon as a command it plans is built (no silent rot)', () => {
    const built = matrix.rows.flatMap((row) =>
      (row.closes?.commands ?? []).filter((name) => registered.has(name)).map((name) => `${row.id}: ${name} is registered`),
    );
    expect(built, 'update the row: llull status, evidence, closes').toEqual([]);
  });

  it('gives every open in-scope row the FR ids that close it, and every out-of-scope row a rationale', () => {
    const problems: string[] = [];
    for (const row of matrix.rows) {
      if (row.llull === 'out_of_scope') {
        if ((row.rationale ?? '').length < 20 || row.priority !== 'WONT')
          problems.push(`${row.id}: out of scope needs priority WONT and a rationale`);
        continue;
      }
      if (row.llull !== 'full' && row.priority !== 'WONT' && (row.closes?.fr.length ?? 0) === 0)
        problems.push(`${row.id}: open without FR`);
      if (row.llull !== 'full' && (row.gap ?? '').length < 10) problems.push(`${row.id}: open without a gap statement`);
      for (const fr of row.closes?.fr ?? [])
        if (!frIds.has(fr) && !systemsFrIds.has(fr)) problems.push(`${row.id}: ${fr} not in a FUNCTIONAL_SPEC`);
    }
    expect(problems).toEqual([]);
  });
});

describe('S3P validation index', () => {
  it('proves only existing FR / TR ids and proves every FR at least once', () => {
    expect(frIds.size).toBeGreaterThan(20);
    expect(trIds.size).toBeGreaterThan(10);
    const unknown = cases.flatMap((vc) => vc.proves.filter((id) => !frIds.has(id) && !trIds.has(id)).map((id) => `${vc.id}: ${id}`));
    expect(unknown).toEqual([]);
    const proven = new Set(cases.flatMap((vc) => vc.proves));
    expect([...frIds].filter((id) => !proven.has(id))).toEqual([]);
  });

  it('has unique VC ids, gating only on grade A, closed forms and spec budgets', () => {
    const ids = cases.map((vc) => vc.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.every((id) => /^VC-S3P-\d{2}$/.test(id))).toBe(true);
    expect(cases.filter((vc) => vc.gating && !['A', 'closed form', 'target'].includes(vc.grade)).map((vc) => vc.id)).toEqual([]);
  });

  it('links plans and cases both ways', () => {
    const problems: string[] = [];
    const known = new Set(cases.map((vc) => vc.id));
    for (const vc of cases) {
      if (vc.plan === undefined) continue;
      const path = `${PACK}/validation/${vc.plan}`;
      if (!existsSync(resolve(root, path))) {
        problems.push(`${vc.id}: plan ${vc.plan} missing`);
        continue;
      }
      const plan = JSON.parse(read(path)) as { validates?: string[] };
      if (!(plan.validates ?? []).includes(vc.id)) problems.push(`${vc.id}: ${vc.plan} does not list it in validates`);
      for (const id of plan.validates ?? []) if (!known.has(id)) problems.push(`${vc.plan}: validates unknown ${id}`);
    }
    expect(problems).toEqual([]);
  });

  it('resolves every closedForm pointer in expected_closed_forms.json', () => {
    const missing = cases
      .filter((vc) => vc.closedForm !== undefined)
      .filter((vc) => {
        const [block, id] = (vc.closedForm as string).split('/');
        return closed[block as string]?.[id as string] === undefined;
      });
    expect(missing.map((vc) => vc.id)).toEqual([]);
  });
});

/** Second implementation of the closed forms of derive_expected.py: the two must agree (grade A by "reference code run" twice). */
describe('S3P closed forms: independent recomputation', () => {
  const num = (block: string, id: string, path: string): number => {
    let node: unknown = closed[block]?.[id];
    for (const key of path.split('.')) node = (node as Record<string, unknown> | undefined)?.[key];
    return node as number;
  };
  const near = (actual: number, expected: number, abs: number): void => expect(Math.abs(actual - expected)).toBeLessThanOrEqual(abs);

  it('HVAC: Huebscher and Heyt-Diaz equivalent diameters, Altshul-Tsal gradient, sheet area', () => {
    const huebscher = (a: number, b: number): number => (1.3 * pow(a * b, 0.625)) / pow(a + b, 0.25);
    near(huebscher(600, 300), num('hvac', 'VC-S3P-01', 'rect600x300.equivalentDiameterMm'), 1e-3);
    near(huebscher(1000, 250), num('hvac', 'VC-S3P-01', 'rect1000x250.equivalentDiameterMm'), 1e-3);
    const area = (Math.PI * 250 ** 2) / 4 + 250 * 350;
    const perimeter = Math.PI * 250 + 700;
    near((1.55 * pow(area, 0.625)) / pow(perimeter, 0.25), num('hvac', 'VC-S3P-01', 'flatOval600x250.equivalentDiameterMm'), 1e-3);
    const d = 0.4;
    const v = 1 / ((Math.PI * d * d) / 4);
    const pv = 0.5 * 1.204 * v * v;
    const re = (v * d) / 1.516e-5;
    const f1 = 0.11 * pow(0.09e-3 / d + 68 / re, 0.25);
    const f = f1 >= 0.018 ? f1 : 0.85 * f1 + 0.0028;
    near((f / d) * pv, num('hvac', 'VC-S3P-02', 'round400_q1.pressureGradientPaPerM'), 1e-4);
    near(2 * (0.6 + 0.3) * 3, num('hvac', 'VC-S3P-05', 'rect600x300L3000SheetM2'), 1e-9);
    expect(num('hvac', 'VC-S3P-03', 'selectedDiameterMm')).toBe(450);
  });

  it('raceway: conduit and tray fill, routed cable length', () => {
    const inner = 1.049 * 25.4;
    near((3 * 64) / (inner * inner), num('raceway', 'VC-S3P-06', 'three8mm.fill'), 1e-4);
    near((2 * 144) / (inner * inner), num('raceway', 'VC-S3P-06', 'two12mm.fill'), 1e-4);
    near((60 * Math.PI * 400) / 4 / 30000, num('raceway', 'VC-S3P-07', 'sixtyCables20mm.fill'), 1e-4);
    expect(num('raceway', 'VC-S3P-09', 'routedLengthMm')).toBe(3500 + 20000 + 15000 + 3000);
  });

  it('supports: tributary load, rod length; fireproofing: encasement and contour', () => {
    const steel = Math.PI * (114.3 - 6.02) * 6.02 * 7850e-6;
    const inner = (114.3 - 12.04) / 1000;
    const water = (Math.PI / 4) * inner * inner * 998.2;
    near((steel + water) * 4 * 9.80665, num('supports', 'VC-S3P-10', 'supportLoadN'), 0.01);
    near(5000 - 50 - (4200 + 114.3 / 2 + 40), num('supports', 'VC-S3P-11', 'rodLengthMm'), 1e-6);
    const steelArea = 42.2 / 0.00785;
    near(250 * 400 - steelArea, num('fireproofing', 'VC-S3P-17', 'boxEncasementAreaMm2'), 1e-3);
    near(2 * 300 + 4 * 150 - 2 * 7.1, num('fireproofing', 'VC-S3P-18', 'perimeterMm'), 1e-9);
  });

  it('geometry: mirrored nozzle, local coordinates, mitre segments, foundation mass ratio', () => {
    expect(closed['geometry']?.['VC-S3P-21']?.['N2']).toEqual({ position: [16500, 2000, 1000], direction: [-1, 0, 0] });
    const theta = (30 * Math.PI) / 180;
    near(1000 * Math.cos(theta), num('geometry', 'VC-S3P-22', 'local.0'), 1e-4);
    near(-1000 * Math.sin(theta), num('geometry', 'VC-S3P-22', 'local.1'), 1e-4);
    near(2 * 300 * Math.tan((15 * Math.PI) / 180), num('geometry', 'VC-S3P-23', 'interiorSegmentMm'), 1e-3);
    near((1.5 * 0.9 * 0.6 * 2400) / 650, num('foundation', 'VC-S3P-15', 'massRatio'), 1e-4);
  });
});

describe('S3P rendered matrix', () => {
  it('PARITY_MATRIX.md is up to date', () => {
    const rendered = render();
    if (process.env['UPDATE_S3P_MATRIX']) writeFileSync(resolve(root, `${PACK}/PARITY_MATRIX.md`), rendered);
    expect(read(`${PACK}/PARITY_MATRIX.md`)).toBe(rendered);
  });
});
