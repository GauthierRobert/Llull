/** Post-stall model of an aero surface (13 FLT M4b): Viterna–Corrigan continuity and flat-plate limits, lookup per side, refusals, command, load validation. */
import { describe, expect, it } from 'vitest';
import type { CadDocument } from '@core/model/types';
import { execute } from '@core/commands/registry';
import type { AeroSurface, AeroTable, PostStall } from '@dynamics/flight/aeroModel';
import { lookupAero } from '@dynamics/flight/aeroTable';
import { aeroOutput, compileAero } from '@dynamics/flight/aeroSurface';
import { flightDocument } from '@dynamics/flight/document';
import { lookupWithPostStall, postStallOf, viterna, viternaCdMax } from '@dynamics/flight/postStall';
import { expectNoOp } from '../../helpers/expectNoOp';
import { airframe, G } from './flightFixture';

const table: AeroTable = {
  alphaDeg: [-8, -4, 0, 4, 8],
  pivotDeg: [0, 10],
  cl: [
    [-0.8, -0.78],
    [-0.4, -0.2],
    [0, 0.2],
    [0.4, 0.6],
    [0.8, 0.78],
  ],
  cd: [
    [0.05, 0.05],
    [0.03, 0.03],
    [0.02, 0.02],
    [0.03, 0.03],
    [0.05, 0.06],
  ],
  cm: [
    [0.02, 0.02],
    [0.01, 0.01],
    [0, 0],
    [-0.01, -0.01],
    [-0.02, -0.03],
  ],
};
const stall: PostStall = { model: 'viterna-corrigan', cdMax: 1.2, cdMaxSource: 'given', stallAlphaDeg: [-8, 8] };
const surface = (postStall: PostStall | undefined): AeroSurface => ({
  id: 'w',
  bodyId: 'b',
  momentCentre: [0, 0, 0],
  forward: '+x',
  refAreaM2: 2,
  refChordM: 1,
  refSpanM: 4,
  airDensity: 1.2,
  table,
  validAlphaDeg: [-8, 8],
  profileDrag: { cd0: 0.01, clMax: 0.8, source: null },
  ...(postStall === undefined ? {} : { postStall }),
  provenance: 'vlm+polar',
  unverified: true,
  servo: { rateDegS: 10, minDeg: 0, maxDeg: 10, neutralDeg: 0 },
  inputsHash: 'a',
  designHash: 'b',
  solver: { engine: 'ts', panels: 1, calls: 1 },
  defaulted: [],
});

describe('viterna', () => {
  it('is continuous at the stall point in CL and CD, and CL = 0, CD = CDmax at 90 degrees', () => {
    for (const point of [
      { alphaDeg: 8, cl: 0.8, cd: 0.05 },
      { alphaDeg: 15, cl: 1.4, cd: 0.12 },
      { alphaDeg: 20, cl: 0.9, cd: 0.3 },
    ]) {
      const at = viterna(point.alphaDeg, point, 1.3);
      expect(at.cl).toBeCloseTo(point.cl, 12);
      expect(at.cd).toBeCloseTo(point.cd, 12);
      const flat = viterna(90, point, 1.3);
      expect(flat.cl).toBeCloseTo(0, 12);
      expect(flat.cd).toBeCloseTo(1.3, 12);
    }
  });

  it('a stall point on the flat-plate curve gives the Newtonian flat plate CL = CDmax/2 sin 2α, CD = CDmax sin² α all the way', () => {
    const cdMax = 1.25;
    const rad = (deg: number): number => (deg * Math.PI) / 180;
    const point = { alphaDeg: 12, cl: (cdMax / 2) * Math.sin(2 * rad(12)), cd: cdMax * Math.sin(rad(12)) ** 2 };
    for (const deg of [12, 20, 35, 45, 60, 75, 89]) {
      const at = viterna(deg, point, cdMax);
      expect(at.cl).toBeCloseTo((cdMax / 2) * Math.sin(2 * rad(deg)), 12);
      expect(at.cd).toBeCloseTo(cdMax * Math.sin(rad(deg)) ** 2, 12);
    }
    // the maximum of the flat-plate lift is at 45 degrees: CL = CDmax / 2
    expect(viterna(45, point, cdMax).cl).toBeCloseTo(cdMax / 2, 12);
  });

  it('clamps the angle into [stall, 90]', () => {
    const point = { alphaDeg: 8, cl: 0.8, cd: 0.05 };
    expect(viterna(3, point, 1.2)).toEqual(viterna(8, point, 1.2));
    expect(viterna(120, point, 1.2)).toEqual(viterna(90, point, 1.2));
  });

  it("CDmax = 1.11 + 0.018 AR within Viterna's fit range only", () => {
    expect(viternaCdMax(10)).toBeCloseTo(1.29, 12);
    expect(viternaCdMax(50)).toBeCloseTo(2.01, 12);
    expect(viternaCdMax(50.1)).toBeNull();
    expect(viternaCdMax(0)).toBeNull();
  });
});

describe('lookupWithPostStall', () => {
  it('is the plain table inside it and without a post-stall block (held at the edge, flagged outside)', () => {
    expect(lookupWithPostStall(surface(stall), 2, 5)).toEqual(lookupAero(table, 2, 5));
    expect(lookupWithPostStall(surface(stall), 2, 5).postStall).toBe(false);
    expect(lookupWithPostStall(surface(undefined), 20, 0)).toEqual(lookupAero(table, 20, 0));
    expect(lookupWithPostStall(surface(undefined), 20, 0).outside).toBe(true);
  });

  it('is continuous with the table at both stall edges, at every pivot angle, and not flagged outside', () => {
    for (const pivot of [0, 5, 10]) {
      for (const edge of [-8, 8]) {
        const inside = lookupWithPostStall(surface(stall), edge, pivot);
        const justPast = lookupWithPostStall(surface(stall), edge + Math.sign(edge) * 1e-9, pivot);
        expect(justPast.cl).toBeCloseTo(inside.cl, 6);
        expect(justPast.cd).toBeCloseTo(inside.cd, 6);
        expect(justPast.cm).toBeCloseTo(inside.cm, 12);
        expect(justPast.outside).toBe(false);
      }
    }
  });

  it('goes to CL 0 and CD CDmax at 90 degrees on both sides; CL is odd and CD even for a symmetric table; Cm is held', () => {
    const symmetric: AeroTable = {
      ...table,
      cl: table.cl.map((_, i) => table.cl[4 - i]!.map((v) => -v)),
      cd: table.cd.map((_, i) => table.cd[4 - i]!),
      cm: table.cm.map((_, i) => table.cm[4 - i]!.map((v) => -v)),
    };
    const sym = { ...surface(stall), table: symmetric };
    for (const deg of [15, 30, 60, 89.999]) {
      const positive = lookupWithPostStall(sym, deg, 0);
      const negative = lookupWithPostStall(sym, -deg, 0);
      expect(negative.cl).toBeCloseTo(-positive.cl, 10);
      expect(negative.cd).toBeCloseTo(positive.cd, 10);
    }
    const flat = lookupWithPostStall(surface(stall), 89.999999, 0);
    expect(flat.cl).toBeCloseTo(0, 5);
    expect(flat.cd).toBeCloseTo(1.2, 5);
    expect(lookupWithPostStall(surface(stall), -89.999999, 0).cd).toBeCloseTo(1.2, 5);
    expect(lookupWithPostStall(surface(stall), 30, 0).cm).toBe(lookupAero(table, 8, 0).cm);
  });

  it('a side that did not stall is held at the table edge as before; the pivot axis still flags outside', () => {
    const oneSided = surface({ ...stall, stallAlphaDeg: [null, 8] });
    expect(lookupWithPostStall(oneSided, -20, 0)).toEqual(lookupAero(table, -20, 0));
    expect(lookupWithPostStall(oneSided, 20, 0).cl).not.toBe(lookupAero(table, 20, 0).cl);
    expect(lookupWithPostStall(oneSided, 20, 99).outside).toBe(true);
  });

  it('aeroOutput uses it: lift falls beyond the stall and the force is flat-plate drag dominated near 90 degrees', () => {
    const runtime = compileAero(surface(stall), [0, 0, 0], 1);
    const still = { position: [0, 0, 0], orientation: [1, 0, 0, 0], angularVelocity: [0, 0, 0] } as const;
    // forward +x: the air comes from +x relative to the body when it moves along +x; α from the vertical share of the relative velocity
    const at = (deg: number): ReturnType<typeof aeroOutput> =>
      aeroOutput(
        runtime,
        { ...still, linearVelocity: [20 * Math.cos((deg * Math.PI) / 180), 0, -20 * Math.sin((deg * Math.PI) / 180)] },
        0,
      );
    const edge = at(8);
    const past = at(12);
    expect(edge.cl).toBeCloseTo(lookupAero(table, 8, 0).cl, 6);
    expect(past.outside).toBe(false);
    expect(past.postStall).toBe(true);
    expect(edge.postStall).toBe(false);
    expect(past.cd).toBeGreaterThan(edge.cd);
    expect(at(80).cd).toBeGreaterThan(1);
  });
});

describe('postStallOf', () => {
  const single: AeroTable = {
    alphaDeg: [-4, 0, 4],
    pivotDeg: [0],
    cl: [[-0.29], [0], [0.29]],
    cd: [[0.02], [0.01], [0.02]],
    cm: [[0], [0], [0]],
  };
  const dropped = { validAlphaDeg: [-4, 4] as const, droppedAlphaDeg: [-10, -8, 8, 10], table: single };
  it('builds the block: the stall angles are the table edges that were exceeded, CDmax from the aspect ratio unless given', () => {
    expect(postStallOf(undefined, 0.3, dropped, 10)).toEqual({
      model: 'viterna-corrigan',
      cdMax: 1.11 + 0.018 * 10,
      cdMaxSource: 'viterna-aspect-ratio',
      stallAlphaDeg: [-4, 4],
    });
    expect(postStallOf(1.5, 0.3, { ...dropped, droppedAlphaDeg: [8] }, 99)).toEqual({
      model: 'viterna-corrigan',
      cdMax: 1.5,
      cdMaxSource: 'given',
      stallAlphaDeg: [null, 4],
    });
  });
  it('refuses without clMax, without a stalled side, and for an aspect ratio outside the fit without cdMax', () => {
    expect(postStallOf(undefined, null, dropped, 10)).toContain('needs profileDrag.clMax');
    expect(postStallOf(undefined, 0.3, { ...dropped, droppedAlphaDeg: [] }, 10)).toContain('never stalls');
    // a stall edge at 0 or beyond 90 is no stall side
    expect(postStallOf(undefined, 0.3, { ...dropped, validAlphaDeg: [0, 4], droppedAlphaDeg: [-2] }, 10)).toContain('never stalls');
    expect(postStallOf(undefined, 0.3, dropped, 60)).toContain('cdMax is required');
  });
  it('refuses a multi-pivot table whose pivot columns are not all at the stall at the edge (one stall angle cannot serve them)', () => {
    const multi: AeroTable = {
      ...single,
      pivotDeg: [-10, 10],
      cl: [
        [-0.29, -0.1],
        [0, 0],
        [0.29, 0.1],
      ],
      cd: [
        [1, 1],
        [1, 1],
        [1, 1],
      ],
      cm: [
        [0, 0],
        [0, 0],
        [0, 0],
      ],
    };
    const result = postStallOf(undefined, 0.3, { ...dropped, table: multi }, 10);
    expect(result).toContain('pivot column 10°');
    expect(result).toContain('one stall angle cannot serve all pivot angles');
    // a column of the wrong sign (lift opposite to the stall direction) is not at its stall either, whatever its magnitude
    const wrongSign: AeroTable = {
      ...multi,
      cl: [
        [-0.29, 0.29],
        [0, 0],
        [0.29, 0.29],
      ],
    };
    expect(postStallOf(undefined, 0.3, { ...dropped, table: wrongSign }, 10)).toContain('pivot column 10°');
    const aligned: AeroTable = {
      ...multi,
      cl: [
        [-0.29, -0.29],
        [0, 0],
        [0.29, 0.285],
      ],
    };
    expect(postStallOf(undefined, 0.3, { ...dropped, table: aligned }, 10)).toMatchObject({ stallAlphaDeg: [-4, 4] });
  });
});

describe('generate_aero_table postStall', () => {
  const vehicle = (): CadDocument => airframe(2, [0.1, 0.1, 0.1], [0, 0, -G]);
  const wing = {
    name: 'wing',
    sections: [
      { leadingEdge: [-250, 0, 0], chord: 1000 },
      { leadingEdge: [-250, 3000, 0], chord: 1000 },
    ],
    spanwisePanels: 16,
    chordwisePanels: 4,
  };
  const generate = (profileDrag: Record<string, unknown>, doc = vehicle()): ReturnType<typeof execute> =>
    execute(doc, 'generate_aero_table', { body: 'frame', surfaces: [wing], momentCentre: [0, 0, 0], forward: '-x', id: 'w', profileDrag });

  it('stores the block with CDmax from the aspect ratio, continues the table beyond the stall bound and round-trips load validation', () => {
    const result = generate({ cd0: 0.01, clMax: 0.3, postStall: {} });
    const w = result.document.flight?.aeroSurfaces?.['w'] as AeroSurface;
    expect(w.table.alphaDeg).toEqual([-4, -2, 0, 2, 4]);
    expect(w.postStall).toMatchObject({ model: 'viterna-corrigan', cdMaxSource: 'viterna-aspect-ratio', stallAlphaDeg: [-4, 4] });
    const aspect = w.refSpanM ** 2 / w.refAreaM2;
    expect(w.postStall?.cdMax).toBeCloseTo(1.11 + 0.018 * aspect, 12);
    expect(w.defaulted).toContain('profileDrag.postStall.cdMax');
    expect((result.data as { postStall: unknown }).postStall).toEqual(w.postStall);
    expect(result.summary).toContain('post-stall Viterna-Corrigan CDmax');
    const edge = lookupAero(w.table, 4, 0);
    const past = lookupWithPostStall(w, 4.000001, 0);
    expect(past.cl).toBeCloseTo(edge.cl, 4);
    expect(past.cd).toBeCloseTo(edge.cd, 4);
    expect(lookupWithPostStall(w, 89.9999, 0).cd).toBeCloseTo(w.postStall?.cdMax ?? 0, 3);
    expect(flightDocument.validate(JSON.parse(JSON.stringify(result.document)) as Record<string, unknown>)).toEqual([]);
    expect(generate({ cd0: 0.01, clMax: 0.3, postStall: { cdMax: 1.4 } }).document.flight?.aeroSurfaces?.['w']?.defaulted).not.toContain(
      'profileDrag.postStall.cdMax',
    );
    expect(generate({ cd0: 0.01, clMax: 0.3, postStall: { cdMax: 1.4 } }).summary).toContain('CDmax 1.400 (given)');
    expect(generate({ cd0: 0.01, clMax: 0.3 }).document.flight?.aeroSurfaces?.['w']).not.toHaveProperty('postStall');
  });

  it('refuses a post-stall model without clMax, without a stalled side, or a cdMax out of range', () => {
    const doc = vehicle();
    expectNoOp(generate({ cd0: 0.01, postStall: {} }, doc), doc, 'needs profileDrag.clMax');
    expectNoOp(generate({ cd0: 0.01, clMax: 5, postStall: {} }, doc), doc, 'never stalls');
    expectNoOp(generate({ cd0: 0.01, clMax: 0.3, postStall: { cdMax: 0 } }, doc), doc, 'rejected');
  });

  it('refuses postStall on a pivoting wing whose pivot columns do not stall together', () => {
    const doc = vehicle();
    const result = execute(doc, 'generate_aero_table', {
      body: 'frame',
      surfaces: [{ ...wing, pivots: true }],
      momentCentre: [0, 0, 0],
      forward: '-x',
      id: 'w',
      pivotsDeg: [-10, 10],
      pivotPoint: [-250, 0, 0],
      servo: { rateDegS: 20 },
      profileDrag: { cd0: 0.01, clMax: 1.3, postStall: {} },
    });
    expectNoOp(result, doc, 'one stall angle cannot serve all pivot angles');
  });

  it('load validation rejects a post-stall block that disagrees with its table or has no clMax', () => {
    const good = generate({ cd0: 0.01, clMax: 0.3, postStall: {} }).document;
    const edit = (patch: (surface: Record<string, unknown>) => void): string => {
      const copy = JSON.parse(JSON.stringify(good)) as { flight: { aeroSurfaces: Record<string, Record<string, unknown>> } };
      patch(copy.flight.aeroSurfaces['w'] as Record<string, unknown>);
      return flightDocument.validate(copy as unknown as Record<string, unknown>).join(' | ');
    };
    const block = (s: Record<string, unknown>): { stallAlphaDeg: (number | null)[] } =>
      s['postStall'] as { stallAlphaDeg: (number | null)[] };
    expect(edit((s) => (block(s).stallAlphaDeg = [-3, 4]))).toContain('stallAlphaDeg[0]: must be the first angle');
    expect(edit((s) => (block(s).stallAlphaDeg = [-4, 3]))).toContain('stallAlphaDeg[1]: must be the last angle');
    expect(edit((s) => (block(s).stallAlphaDeg = [null, null]))).toContain('at least one side must have stalled');
    expect(edit((s) => ((s['profileDrag'] as { clMax: null }).clMax = null))).toContain('postStall: needs profileDrag.clMax');
    expect(edit((s) => ((s['postStall'] as { cdMax: number }).cdMax = -1))).toContain('cdMax');
  });
});
