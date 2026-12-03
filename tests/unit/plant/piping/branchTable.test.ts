/**
 * S3P-M11 branch-table results (FR-S3P-21, VC-S3P-35): a lateral (45 degree branch), a half coupling and a stub-in with a reinforcing pad, as table cells LAT / HC / SIP
 * through resolve_branch and add_branch. Hand calculations: header NPS 6 OD 168.3, lateral C 200 each side and M 150, so a lateral at x = 5000 on a 10000 header leaves pieces
 * 4800 / 4800, and a branch leg of 1500 leaves 1500 - 150 = 1350.
 */
import { describe, expect, it } from 'vitest';
import { createEmptyDocument, type CadDocument } from '@core/model/types';
import type { PipingModel } from '@aec/plant/types';
import { apply, data, expectRefusal, ok } from '../../../helpers/commandAssertions';
import { addTie, rteJson } from './rteFixtures';

const piping = (doc: CadDocument): PipingModel => doc.plant?.piping as PipingModel;

const catalog = {
  format: 'llull-piping-catalog',
  schemaVersion: 1,
  id: 'rte-lateral-test',
  version: '1.0.0',
  licence: 'open-data',
  families: [
    {
      id: 'lateral-test',
      type: 'lateral',
      standard: 'ASME B16.9',
      dimensionalStandard: 'ASME',
      ends: ['BW'],
      sizes: [
        {
          nps: 6,
          smallNps: 4,
          outsideDiameter: 168.3,
          centreToEndRun: 200,
          centreToEndBranch: 150,
          centreToEndRunShort: 150,
          provenance: { sourceId: 'test', citation: 'lateral 6x4 C 200 M 150' },
        },
        {
          nps: 6,
          smallNps: 3,
          outsideDiameter: 168.3,
          centreToEndRun: 200,
          provenance: { sourceId: 'test', citation: 'lateral without M' },
        },
      ],
    },
    {
      id: 'pad-test',
      type: 'reinforcingPad',
      standard: 'llull project data',
      dimensionalStandard: 'ASME',
      ends: ['PE'],
      sizes: [
        {
          nps: 6,
          smallNps: 2,
          padOutsideDiameter: 150,
          thickness: 10,
          provenance: { sourceId: 'test', citation: 'pad for 6x2: OD 150, 10 thick' },
        },
      ],
    },
    {
      id: 'half-coupling-test',
      type: 'halfCoupling',
      standard: 'llull project data',
      dimensionalStandard: 'ASME',
      ends: ['BW'],
      sizes: [{ nps: 6, smallNps: 2, height: 45, provenance: { sourceId: 'test', citation: 'half coupling 6x2' } }],
    },
  ],
};

function specDoc(cells: Record<string, Record<string, string>>, withComponents = true, couplingEnds: 'BW' | 'SW' = 'BW'): CadDocument {
  const spec = rteJson<{ components: unknown[] }>('spec_cs150.json');
  const variant = {
    ...spec,
    catalogs: ['rte-lateral-test', 'rte-validation-stub', 'llull-open-piping'],
    components: [
      ...spec.components,
      ...(withComponents
        ? [
            {
              id: 'LAT-6x4',
              type: 'lateral',
              fromNps: 6,
              toNps: 6,
              branchFromNps: 4,
              branchToNps: 4,
              ends: 'BW',
              catalogRef: 'lateral-test',
            },
            {
              id: 'LAT-6x3',
              type: 'lateral',
              fromNps: 6,
              toNps: 6,
              branchFromNps: 3,
              branchToNps: 3,
              ends: 'BW',
              catalogRef: 'lateral-test',
            },
            {
              id: 'HC-6x2',
              type: 'halfCoupling',
              fromNps: 6,
              toNps: 6,
              branchFromNps: 2,
              branchToNps: 2,
              ends: couplingEnds,
              catalogRef: 'half-coupling-test',
            },
            { id: 'PAD-6x2', type: 'reinforcingPad', fromNps: 6, toNps: 6, branchFromNps: 2, branchToNps: 2, catalogRef: 'pad-test' },
          ]
        : []),
    ],
    branchTable: { system: 'NPS', cells },
  };
  let doc = apply(createEmptyDocument(), 'set_units', { units: 'mm' });
  doc = apply(doc, 'import_piping_catalog', { catalog: rteJson('catalog_stub_cs150.json') });
  const adjusted = {
    ...catalog,
    families: catalog.families.map((family) => (family.type === 'halfCoupling' ? { ...family, ends: [couplingEnds] } : family)),
  };
  doc = apply(doc, 'import_piping_catalog', { catalog: adjusted });
  return apply(doc, 'import_pipe_spec', { spec: variant });
}

const CELLS = { '6': { '6': 'T', '4': 'LAT', '3': 'LAT', '2': 'SIP' } };
const COUPLING_CELLS = { '6': { '6': 'T', '2': 'HC' } };

/** A DN150 header of 10000 mm between two tie-ins at z 3000. */
function header(
  cells: Record<string, Record<string, string>> = CELLS,
  couplingEnds: 'BW' | 'SW' = 'BW',
): { doc: CadDocument; headerId: string } {
  let doc = apply(specDoc(cells, true, couplingEnds), 'create_pipeline', { service: 'P', sequence: '6', spec: 'CS150', dn: 150 });
  const lineId = piping(doc).lineOrder[0] as string;
  const a = addTie(doc, 'TA', [0, 0, 3000], [1, 0, 0], { dn: 150 });
  const b = addTie(a.doc, 'TB', [10000, 0, 3000], [-1, 0, 0], { dn: 150 });
  doc = apply(b.doc, 'route_pipe', { lineId, from: { portId: a.id }, to: { portId: b.id } });
  return { doc, headerId: piping(doc).runOrder[0] as string };
}

interface Branch {
  branchRunId: string;
  fitting: string;
  fittingCode: string;
  branchStartMm: number;
  runCentreToEndMm: number | null;
  direction: number[];
  reviewRequired: boolean;
  pipePieces: Array<{ runId: string; cutLengthMm: number }>;
}
const DIAGONAL = [Math.SQRT1_2, Math.SQRT1_2, 0];

describe('resolve_branch: the new table cells (VC-S3P-35)', () => {
  const doc = specDoc(CELLS);
  const resolve = (branchNps: number): Record<string, unknown> =>
    data<Record<string, unknown>>(doc, 'resolve_branch', { specId: 'CS150', headerNps: 6, branchNps });

  it('gives the lateral with its 45 degree angle and its dimensions', () => {
    expect(resolve(4)).toMatchObject({
      fitting: 'LAT',
      fittingName: 'lateral (45 degree branch)',
      branchAnglesDeg: [45, 135],
      type: 'lateral',
    });
    expect(JSON.stringify(resolve(4))).toContain('centreToEndBranch');
  });

  it('gives the stub-in with a reinforcing pad as a pad component and a stub-in flag', () => {
    expect(resolve(2)).toMatchObject({ fitting: 'SIP', stubIn: true, reinforcingPad: true, type: 'reinforcingPad', branchAnglesDeg: [90] });
  });

  it('gives a half coupling as an olet-like component', () => {
    const coupling = data<Record<string, unknown>>(specDoc(COUPLING_CELLS), 'resolve_branch', {
      specId: 'CS150',
      headerNps: 6,
      branchNps: 2,
    });
    expect(coupling).toMatchObject({ fitting: 'HC', fittingName: 'half coupling', type: 'halfCoupling', branchAnglesDeg: [90] });
  });

  it('refuses a cell the spec has no component for with the stable code, and the unchanged table cells keep working', () => {
    const bare = specDoc(CELLS, false);
    expectRefusal(bare, 'resolve_branch', { specId: 'CS150', headerNps: 6, branchNps: 4 }, 'PSC_NO_COMPONENT');
    expect(data<Record<string, unknown>>(bare, 'resolve_branch', { specId: 'CS150', headerNps: 6, branchNps: 6 })).toMatchObject({
      fitting: 'T',
    });
  });
});

describe('add_branch: a lateral (FR-S3P-21)', () => {
  const s = header();
  const lateral = { runId: s.headerId, at: { point: [5000, 0, 3000] }, dn: 100, legs: [{ direction: DIAGONAL, length: 1500 }] };

  it('takes a 45 degree branch: header pieces 4850 / 4800 (long side C 200 downstream, on the side the branch leans toward, short side 150 upstream), branch piece 1500 - 150 = 1350 (M 150)', () => {
    const result = data<Branch>(s.doc, 'add_branch', lateral);
    expect(result).toMatchObject({
      fitting: 'lateral',
      fittingCode: 'LAT',
      branchStartMm: 150,
      runCentreToEndMm: 200,
      reviewRequired: false,
    });
    expect(result.pipePieces.map((piece) => piece.cutLengthMm)).toEqual([4850, 4800, 1350]);
  });

  it('the footprint end of the outlet on the header (rh cot t + rb / sin t = 165.0 mm) stays inside the run side it lands on, for a branch leaning either way', () => {
    const footprintMm = 168.3 / 2 + 114.3 / 2 / Math.SQRT1_2;
    const down = data<Branch>(s.doc, 'add_branch', lateral).pipePieces.map((piece) => piece.cutLengthMm);
    const up = data<Branch>(s.doc, 'add_branch', {
      ...lateral,
      legs: [{ direction: [-Math.SQRT1_2, Math.SQRT1_2, 0], length: 1500 }],
    }).pipePieces.map((piece) => piece.cutLengthMm);
    expect(5000 - (down[1] as number) - 4800).toBeLessThanOrEqual(0);
    expect(10000 - 5000 - (down[1] as number)).toBeGreaterThanOrEqual(footprintMm);
    expect(5000 - (up[0] as number)).toBeGreaterThanOrEqual(footprintMm);
    expect(5000 - (down[0] as number)).toBeLessThan(5000 - (down[1] as number));
  });

  it('also takes the branch leaning against the header flow (135 degrees)', () => {
    const result = data<Branch>(s.doc, 'add_branch', { ...lateral, legs: [{ direction: [-Math.SQRT1_2, Math.SQRT1_2, 0], length: 1500 }] });
    expect(result.fittingCode).toBe('LAT');
    expect(result.pipePieces.map((piece) => piece.cutLengthMm)).toEqual([4800, 4850, 1350]);
  });

  it('refuses a perpendicular branch on a lateral cell, and a 45 degree branch on a tee cell, naming the angles', () => {
    const perpendicular = expectRefusal(
      s.doc,
      'add_branch',
      { ...lateral, legs: [{ direction: '+Y', length: 1500 }] },
      'RTE_NO_FITTING_FOR_ANGLE',
    );
    expect(perpendicular.error?.detail).toMatchObject({ anglesDeg: [45, 135] });
    const tee = header({ '6': { '6': 'T', '4': 'T' } });
    const refused = expectRefusal(tee.doc, 'add_branch', { ...lateral, runId: tee.headerId }, 'RTE_NO_FITTING_FOR_ANGLE');
    expect(refused.error?.detail).toMatchObject({ anglesDeg: [90] });
  });

  it('counts the lateral in piping_takeoff and keeps the header and branch connected', () => {
    const doc = apply(s.doc, 'add_branch', lateral);
    const takeoff = data<{ counts: Record<string, number>; branches: Array<{ kind: string; typeKey: string }> }>(doc, 'piping_takeoff', {});
    expect(takeoff.counts['lateral']).toBe(1);
    expect(takeoff.branches).toEqual([expect.objectContaining({ kind: 'tee', typeKey: 'lateral' })]);
    const graph = data<{ components: string[][] }>(doc, 'piping_connectivity', {});
    expect(graph.components).toHaveLength(1);
  });

  it('refuses a lateral row without the branch dimension M, with the spec code, leaving the document unchanged', () => {
    expectRefusal(s.doc, 'add_branch', { ...lateral, dn: 80 }, 'RTE_SPEC_NO_COMPONENT');
  });

  it('is pure', () => {
    const before = JSON.stringify(s.doc);
    const first = ok(s.doc, 'add_branch', lateral);
    expect(JSON.stringify(s.doc)).toBe(before);
    expect(ok(s.doc, 'add_branch', lateral).document).toEqual(first.document);
  });
});

describe('auto_route_lines: a branch off a LAT cell is a lateral', () => {
  it('routes the header, then a branch to a tie-in 45 degrees off the header (nearTo [4000, 0, 3000], port at [5000, 1000, 3000]): the lateral fitting, 4800-ish pieces', () => {
    let doc = apply(specDoc(CELLS), 'create_pipeline', { service: 'P', sequence: '6', spec: 'CS150', dn: 150 });
    const header = piping(doc).lineOrder.at(-1) as string;
    doc = apply(doc, 'create_pipeline', { service: 'P', sequence: '7', spec: 'CS150', dn: 100 });
    const branch = piping(doc).lineOrder.at(-1) as string;
    const a = addTie(doc, 'TA', [0, 0, 3000], [1, 0, 0], { dn: 150 });
    const b = addTie(a.doc, 'TB', [10000, 0, 3000], [-1, 0, 0], { dn: 150 });
    const c = addTie(b.doc, 'TC', [5000, 1000, 3000], [-Math.SQRT1_2, -Math.SQRT1_2, 0], { dn: 100 });
    const result = ok(c.doc, 'auto_route_lines', {
      lines: [{ lineId: header, from: { portId: a.id }, to: { portId: b.id } }],
      branches: [{ lineId: branch, headerLineId: header, at: { nearTo: [4000, 0, 3000] }, to: { portId: c.id } }],
    });
    const outcome = (result.data as { branches: Array<{ status: string; fitting?: string; message?: string }> }).branches[0];
    expect(outcome?.message).toBeUndefined();
    expect(outcome).toMatchObject({ status: 'routed', fitting: 'lateral' });
  });
});

describe('add_branch: a half coupling', () => {
  it('is an olet-kind part on the header surface: the outlet face is header OD / 2 + height = 84.15 + 45 away', () => {
    const s = header(COUPLING_CELLS);
    const result = ok(s.doc, 'add_branch', {
      runId: s.headerId,
      at: { point: [5000, 0, 3000] },
      dn: 50,
      legs: [{ direction: '+Z', length: 500 }],
    });
    expect(result.data).toMatchObject({ fitting: 'halfCoupling', fittingCode: 'HC', runCentreToEndMm: null });
    expect((result.data as Branch).branchStartMm).toBeCloseTo(129.15, 9);
    const takeoff = data<{ counts: Record<string, number>; branches: Array<{ kind: string }> }>(result.document, 'piping_takeoff', {});
    expect(takeoff.counts['halfCoupling']).toBe(1);
    expect(takeoff.counts['branchWelds']).toBe(1);
    expect(takeoff.branches[0]?.kind).toBe('olet');
  });
});

describe('add_branch: a socket-weld half coupling on butt-weld pipe', () => {
  it('is refused with the connection rule, the document unchanged', () => {
    const s = header(COUPLING_CELLS, 'SW');
    expectRefusal(
      s.doc,
      'add_branch',
      { runId: s.headerId, at: { point: [5000, 0, 3000] }, dn: 50, legs: [{ direction: '+Z', length: 500 }] },
      'RTE_NO_CONNECTION_RULE',
    );
  });
});

describe('add_branch: a stub-in with a reinforcing pad', () => {
  it('is a stub-in part carrying the pad row, flagged for review, counted as stubInPad', () => {
    const s = header();
    const result = ok(s.doc, 'add_branch', {
      runId: s.headerId,
      at: { point: [5000, 0, 3000] },
      dn: 50,
      legs: [{ direction: '+Z', length: 1000 }],
    });
    expect(result.data).toMatchObject({ fitting: 'stubInPad', fittingCode: 'SIP', reviewRequired: true });
    const takeoff = data<{ counts: Record<string, number> }>(result.document, 'piping_takeoff', {});
    expect(takeoff.counts['stubInPad']).toBe(1);
    expect(takeoff.counts['stubIn']).toBeUndefined();
    const check = data<{ issues: Array<{ code: string }> }>(result.document, 'check_piping', {});
    expect(check.issues.map((issue) => issue.code)).toContain('RTE_STUB_IN_REVIEW');
  });
});
