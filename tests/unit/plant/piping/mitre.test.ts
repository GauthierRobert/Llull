/**
 * S3P-M11 mitred turns (FR-S3P-20, VC-S3P-23): route_pipe turn "mitre". Closed form (docs/plant/12-smart3d-parity/validation/data/expected_closed_forms.json VC-S3P-23):
 * 3 cuts turning 90 degrees on R 300 -> 30 degrees per cut, half cut 15, interior segment 2 R tan 15 = 160.77, end segment R tan 15 = 80.385, developed 482.309, arc 471.239.
 */
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { deserializeDocument, serializeDocument } from '@core/commands/persistence/serialization';
import type { CadDocument } from '@core/model/types';
import { pipingErrors } from '@aec/plant/piping/validate';
import { apply, data, expectRefusal, ok } from '../../../helpers/commandAssertions';
import { addTie, cs150Line } from './rteFixtures';
import { conditioned } from '../stress/m3Fixtures';

interface Route {
  runId: string;
  turns: Array<{ turnDeg: number; centreToEnd: number; kind: string; fitting: string; mitreJoints?: number; segmentLengthsMm?: number[] }>;
  counts: Record<string, number>;
  pipePieces: Array<{ cutLengthMm: number }>;
  centrelineLengthMm: number;
  warnings: Array<{ code: string; detail: Record<string, unknown> }>;
}
interface Takeoff {
  counts: Record<string, number>;
  parts: Array<{ typeKey: string; mitreJoints?: number; segmentLengthsMm?: number[]; developedLengthMm?: number; radiusMm?: number }>;
}

const MITRE = { turn: 'mitre', mitreJoints: 3, radiusMm: 300 };

/** A DN100 line from a butt-weld tie-in at the origin facing +X: +X 3000, then +Y 3000 (open end): one 90 degree turn. */
function scene(): { doc: CadDocument; lineId: string; tie: string } {
  const line = cs150Line(100, '7001');
  const a = addTie(line.doc, 'MIT-A', [0, 0, 0], [1, 0, 0]);
  return { doc: a.doc, lineId: line.lineId, tie: a.id };
}
const route = (extra: Record<string, unknown> = MITRE): Record<string, unknown> => {
  const s = scene();
  return {
    lineId: s.lineId,
    from: { portId: s.tie },
    legs: [
      { direction: '+X', length: 3000 },
      { direction: '+Y', length: 3000 },
    ],
    ...extra,
  };
};

describe('route_pipe turn "mitre" (VC-S3P-23, 1e-3 mm)', () => {
  const s = scene();
  const params = route();
  const result = ok(s.doc, 'route_pipe', params);
  const data1 = result.data as unknown as Route;

  it('makes the turn a mitred bend: tangent R tan(45) = 300, 4 segments 80.385 / 160.770 / 160.770 / 80.385, developed 482.309', () => {
    expect(data1.turns).toHaveLength(1);
    const turn = data1.turns[0];
    expect(turn).toMatchObject({ turnDeg: 90, centreToEnd: 300, kind: 'mitre', fitting: 'pipeMitre', mitreJoints: 3 });
    const [end, interior] = [80.385, 160.77];
    expect(turn?.segmentLengthsMm).toHaveLength(4);
    [end, interior, interior, end].forEach((expected, index) => expect(turn?.segmentLengthsMm?.[index]).toBeCloseTo(expected, 3));
    expect(turn?.segmentLengthsMm?.reduce((sum, length) => sum + length, 0)).toBeCloseTo(482.309, 3);
  });

  it('cuts the pipe pieces to the tangent length and counts the cuts as welds (3 mitre welds, separate from the butt welds to the pipe)', () => {
    expect(data1.pipePieces.map((piece) => piece.cutLengthMm)).toEqual([2700, 2700]);
    expect(data1.counts).toMatchObject({ pipeMitre: 1, mitreWelds: 3 });
    expect(data1.counts['buttWelds']).toBe(3);
    expect(data1.centrelineLengthMm).toBeCloseTo(6000 - 600 + 482.309, 3);
  });

  it('lists the part in piping_takeoff with its cuts, segments, radius and developed length', () => {
    const takeoff = data<Takeoff>(result.document, 'piping_takeoff', {});
    expect(takeoff.counts).toMatchObject({ pipeMitre: 1, mitreWelds: 3 });
    const part = takeoff.parts.find((row) => row.typeKey === 'pipeMitre');
    expect(part).toMatchObject({ mitreJoints: 3, radiusMm: 300 });
    expect(part?.developedLengthMm).toBeCloseTo(482.309, 3);
    expect(part?.segmentLengthsMm?.[1]).toBeCloseTo(160.77, 3);
  });

  it('flags RTE_NONSTANDARD_FITTING for the reviewer with the cuts and segments, in the route and in check_piping', () => {
    const warning = data1.warnings.find((entry) => entry.code === 'RTE_NONSTANDARD_FITTING');
    expect(warning?.detail).toMatchObject({ kind: 'mitre', mitreJoints: 3, radiusMm: 300, tangentMm: 300, cutDeflectionDeg: 30 });
    expect(warning?.detail['developedLengthMm']).toBeCloseTo(482.309, 3);
    const check = data<{ issues: Array<{ code: string; message: string }> }>(result.document, 'check_piping', {});
    const issue = check.issues.find((entry) => entry.code === 'RTE_NONSTANDARD_FITTING');
    expect(issue?.message).toContain('mitred bend of 3 cut(s)');
    expect(issue?.message).toContain('code-specific');
  });

  it('writes the PCF as the 4 pipe segments of the mitre (item code of the mitre), so the cuts are welds of the network; the isometric carries them', () => {
    const files = data<{ files: Array<{ content: string; countsByType: Record<string, number> }> }>(
      result.document,
      'export_pcf',
      {},
    ).files;
    const [file] = files;
    expect(file?.countsByType['BEND']).toBeUndefined();
    expect(file?.countsByType['PIPE']).toBe(2 + 4);
    expect(file?.content).toContain('ITEM-CODE CS150-P-BW-100-MITRE3');
    expect(file?.content).toContain('mitred bend: 3 cut(s) (shop welds)');
  });

  it('draws the isometric of the mitred line from the same network, flagged for review', () => {
    const lineId = result.document.plant?.piping?.lineOrder[0] as string;
    const iso = data<{ reviewRequired: boolean; svg?: string }>(result.document, 'export_isometric', { lineId, formats: ['svg'] });
    expect(iso.reviewRequired).toBe(true);
  });

  it('stores the intent only: the run keeps { joints, radiusMm }, parts are derived', () => {
    const run = result.document.plant?.piping?.runs[data1.runId];
    expect(run?.mitre).toEqual({ joints: 3, radiusMm: 300 });
    expect(run).not.toHaveProperty('parts');
  });

  it('leaves a route without turn "mitre" exactly as before (no mitre record, standard elbow)', () => {
    const plain = ok(s.doc, 'route_pipe', route({}));
    const plainRoute = plain.data as unknown as Route;
    expect(plainRoute.turns[0]).toMatchObject({ kind: 'standard' });
    expect(plain.document.plant?.piping?.runs[plainRoute.runId]).not.toHaveProperty('mitre');
    expect(plainRoute.counts['mitreWelds']).toBeUndefined();
  });

  it('is pure and deterministic', () => {
    const before = JSON.stringify(s.doc);
    const again = execute(s.doc, 'route_pipe', params);
    expect(JSON.stringify(s.doc)).toBe(before);
    expect(again.document).toEqual(result.document);
  });

  it('survives save and load', () => {
    const loaded = deserializeDocument(serializeDocument(result.document));
    expect(loaded.plant?.piping?.runs[data1.runId]?.mitre).toEqual({ joints: 3, radiusMm: 300 });
  });
});

describe('the cuts of a mitred bend are numbered welds', () => {
  it('weld_list numbers the 3 cuts as shop welds next to the 2 butt welds to the pipe (5 welds, no extra for the tie-in)', () => {
    const made = ok(scene().doc, 'route_pipe', route());
    const lineId = made.document.plant?.piping?.lineOrder[0] as string;
    const numbered = apply(made.document, 'number_welds', { lineId });
    const list = data<{ welds: Array<{ number: string; kind: string; spool: string; componentIds: string[] }> }>(numbered, 'weld_list', {
      lineId,
    });
    const cuts = list.welds.filter((weld) => weld.componentIds.every((id) => id.includes('/seg-')));
    expect(cuts).toHaveLength(3);
    expect(list.welds.length).toBe(5);
    expect(cuts.every((weld) => weld.kind === 'shop' && weld.spool.length > 0)).toBe(true);
  });
});

describe('the body of a mitred bend is its real segments', () => {
  it('a closed mesh whose volume is the section polygon area x the developed centreline length (outward normals), not the arc envelope', () => {
    const made = ok(scene().doc, 'route_pipe', route());
    const runId = (made.data as unknown as Route).runId;
    const mesh = made.document.entities[`${runId}/elbow-1`] as unknown as {
      kind: string;
      mesh: { positions: number[]; indices: number[] };
    };
    expect(mesh.kind).toBe('mesh');
    const p = mesh.mesh.positions;
    let volume = 0;
    for (let t = 0; t < mesh.mesh.indices.length; t += 3) {
      const [a, b, c] = [
        (mesh.mesh.indices[t] as number) * 3,
        (mesh.mesh.indices[t + 1] as number) * 3,
        (mesh.mesh.indices[t + 2] as number) * 3,
      ];
      volume +=
        ((p[a] as number) * ((p[b + 1] as number) * (p[c + 2] as number) - (p[b + 2] as number) * (p[c + 1] as number)) -
          (p[a + 1] as number) * ((p[b] as number) * (p[c + 2] as number) - (p[b + 2] as number) * (p[c] as number)) +
          (p[a + 2] as number) * ((p[b] as number) * (p[c + 1] as number) - (p[b + 1] as number) * (p[c] as number))) /
        6;
    }
    const r = 114.3 / 2;
    const polygonArea = 8 * r * r * Math.sin((2 * Math.PI) / 16);
    expect(volume / (polygonArea * 482.309)).toBeCloseTo(1, 3);
  });
});

describe('a tap on a mitred bend stands on the pipe wall of a segment, not on a cut vertex', () => {
  it('3 cuts: the tap is R + OD / 2 from the bend centre along the segment normal (the old crown was 12.6 mm inside the wall)', () => {
    const s = scene();
    const made = ok(s.doc, 'route_pipe', route());
    const runId = (made.data as unknown as Route).runId;
    const part = data<{ parts: Array<{ id: string; typeKey: string }> }>(made.document, 'piping_takeoff', { runId }).parts.find(
      (row) => row.typeKey === 'pipeMitre',
    );
    const tap = data<{ surfacePoint: number[]; direction: number[] }>(made.document, 'add_pipe_tap', {
      on: { runPart: { partId: part?.id } },
      dn: 20,
      purpose: 'drain',
      endType: 'SW',
    });
    const [cx, cy] = [2700, 300];
    const along =
      ((tap.surfacePoint[0] as number) - cx) * (tap.direction[0] as number) +
      ((tap.surfacePoint[1] as number) - cy) * (tap.direction[1] as number);
    expect(along).toBeCloseTo(300 + 114.3 / 2, 3);
  });
});

describe('a mitred turn is not analysed as a smooth bend', () => {
  it('pipe stress refuses a model with a mitred turn (PST_COMPONENT_UNSUPPORTED) instead of applying the smooth-bend flexibility and SIF', () => {
    const made = ok(scene().doc, 'route_pipe', route());
    const runId = (made.data as unknown as Route).runId;
    const model = ok(made.document, 'create_stress_model', { name: 'mitre', pipeIds: [runId], rule: 'B31.3-2018' });
    const modelId = (model.data as { modelId?: string }).modelId ?? model.affected[0];
    const check = execute(conditioned(model.document, modelId as string), 'check_pipe_stress', { modelId: modelId as string });
    expect(JSON.stringify(check.data ?? check.summary)).toContain('PST_COMPONENT_UNSUPPORTED');
    expect(JSON.stringify(check.data ?? check.summary)).toContain('mitred turn');
  });
});

describe('route_pipe turn "mitre": refusals with stable codes, the document unchanged', () => {
  const s = scene();
  const refuse = (extra: Record<string, unknown>, code: string, path?: string): void => {
    expectRefusal(s.doc, 'route_pipe', route(extra), code, path);
  };

  it('needs the cuts, refuses them without the turn, and refuses bendRadius or a branch start with it', () => {
    refuse({ turn: 'mitre', radiusMm: 300 }, 'RTE_MITRE_INVALID', 'mitreJoints');
    refuse({ mitreJoints: 3 }, 'RTE_MITRE_INVALID', 'mitreJoints');
    refuse({ radiusMm: 300 }, 'RTE_MITRE_INVALID', 'radiusMm');
    refuse({ ...MITRE, bendRadius: 300 }, 'RTE_MITRE_INVALID', 'bendRadius');
  });

  it('refuses a cut over 45 degrees, a radius below one outside diameter and a missing radius', () => {
    const over = expectRefusal(s.doc, 'route_pipe', route({ turn: 'mitre', mitreJoints: 1, radiusMm: 300 }), 'RTE_MITRE_INVALID');
    expect(over.error?.detail).toMatchObject({ joints: 1, maxDeflectionDeg: 45, deflectionDeg: 90 });
    refuse({ turn: 'mitre', mitreJoints: 3, radiusMm: 100 }, 'RTE_MITRE_INVALID');
    const none = expectRefusal(s.doc, 'route_pipe', route({ turn: 'mitre', mitreJoints: 3 }), 'RTE_MITRE_INVALID');
    expect(none.summary).toContain('radius');
  });

  it('refuses hostile numbers at the schema', () => {
    refuse({ turn: 'mitre', mitreJoints: 0, radiusMm: 300 }, 'CMD_INVALID_PARAMS');
    refuse({ turn: 'mitre', mitreJoints: 21, radiusMm: 300 }, 'CMD_INVALID_PARAMS');
    refuse({ turn: 'mitre', mitreJoints: 2.5, radiusMm: 300 }, 'CMD_INVALID_PARAMS');
    refuse({ turn: 'mitre', mitreJoints: 3, radiusMm: -5 }, 'CMD_INVALID_PARAMS');
    refuse({ turn: 'mitre', mitreJoints: 3, radiusMm: 1e12 }, 'CMD_INVALID_PARAMS');
    refuse({ turn: 'arc', mitreJoints: 3 }, 'CMD_INVALID_PARAMS');
  });

  it('refuses a mitre on a branch start', () => {
    const header = ok(s.doc, 'route_pipe', route({}));
    const runId = (header.data as unknown as Route).runId;
    expectRefusal(
      header.document,
      'route_pipe',
      { lineId: s.lineId, from: { onRun: { runId, at: { leg: 0, distance: 1500 } } }, legs: [{ direction: '+Z', length: 1000 }], ...MITRE },
      'RTE_MITRE_INVALID',
      'turn',
    );
  });
});

describe('a stored mitre is validated at load with the command bounds', () => {
  it('rejects a malformed record with its path', () => {
    const s = scene();
    const good = ok(s.doc, 'route_pipe', route()).document;
    const runId = good.plant?.piping?.runOrder[0] as string;
    const piping = good.plant?.piping as NonNullable<NonNullable<CadDocument['plant']>['piping']>;
    const withMitre = (mitre: unknown): string[] =>
      pipingErrors({ ...piping, runs: { ...piping.runs, [runId]: { ...piping.runs[runId], mitre } } });
    expect(withMitre({ joints: 3, radiusMm: 300 })).toEqual([]);
    expect(withMitre({ joints: 3 })).toEqual([]);
    expect(withMitre({ joints: 0 })[0]).toContain('mitre.joints');
    expect(withMitre({ joints: 21 })[0]).toContain('mitre.joints');
    expect(withMitre({ joints: 2.5 })[0]).toContain('mitre.joints');
    expect(withMitre({ joints: 3, radiusMm: -1 })[0]).toContain('mitre.radiusMm');
    expect(withMitre({ joints: 3, radiusMm: 1e12 })[0]).toContain('mitre.radiusMm');
    expect(withMitre({ joints: 3, extra: 1 })[0]).toContain('unknown members');
    expect(withMitre('x')[0]).toContain('mitre must be');
  });
});
