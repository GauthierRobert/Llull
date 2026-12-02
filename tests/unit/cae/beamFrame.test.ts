/** Beam frame follows the part (resized / turned), edge targets, several parts, the mapper on parallel and far-offset bars. */

import { describe, expect, it } from 'vitest';
import type { FeMeshArtifact, FeResultsArtifact } from '@core/model/analysis';
import type { CadDocument, Entity } from '@core/model/types';
import { beamFrameOf } from '@cae/beam/geometry';
import { beamSectionCards } from '@cae/beam/deck';
import { beamLineWeights } from '@cae/beam/lineLoad';
import { buildBeamMesh } from '@cae/beam/mesh';
import { buildDeckContext } from '@cae/decks/context';
import { mapBeamResults } from '@cae/beam/results';
import { writeInp } from '@cae/decks/inpWriter';
import { meshRequest } from '@cae/hash/meshRequest';
import { barDocument, beamMeshOf, caseOf, frdNodes, must, supportsAndLoad } from './beamFixtures';

const withEntity = (doc: CadDocument, id: string, change: Record<string, unknown>): CadDocument =>
  ({ ...doc, entities: { ...doc.entities, [id]: { ...doc.entities[id], ...change } } }) as CadDocument;

const deckOf = (doc: CadDocument, analysisId: string): string => {
  const written = writeInp(doc, analysisId, beamMeshOf(doc, analysisId).mesh);
  return 'text' in written ? written.text : `${written.code}: ${written.message}`;
};

describe('beam frame follows the part', () => {
  /** A modal case needs no supports or loads, so the targets do not pin the geometry. */
  const ready = (): ReturnType<typeof barDocument> => barDocument({}, 'modal');

  it('re-reads section and 1-axis when the part is turned about its axis or resized (geometry-derived section)', () => {
    const { doc, barId, analysisId } = ready();
    expect(deckOf(doc, analysisId)).toContain('SECTION=RECT\n20, 10\n0, 0, 1\n');
    const turned = withEntity(doc, barId, { rotation: [Math.PI / 2, 0, 0] });
    expect(deckOf(turned, analysisId)).toContain('SECTION=RECT\n10, 20\n0, 0, 1\n');
    const resized = withEntity(doc, barId, { size: [200, 10, 30], position: [100, 5, 15] });
    const text = deckOf(resized, analysisId);
    expect(text).toContain('SECTION=RECT\n30, 10\n0, 0, 1\n');
    expect(beamMeshOf(resized, analysisId).mesh.nodes.at(-1)?.[1]).toBeCloseTo(200, 9);
  });

  it('keeps an explicit section, and refuses a part that no longer fits its stored axis or is no longer a beam', () => {
    const { doc, barId, analysisId } = ready();
    const given = must(doc, 'set_part_idealization', {
      analysisId,
      entityId: barId,
      idealization: 'beam',
      beamSection: { kind: 'rect', width: 6, height: 4 },
    });
    expect(deckOf(withEntity(given, barId, { size: [200, 10, 30], position: [100, 5, 15] }), analysisId)).toContain('SECTION=RECT\n6, 4\n');
    const refused = (change: Record<string, unknown>): string => {
      const request = meshRequest(withEntity(doc, barId, change), analysisId);
      if ('code' in request) return request.code;
      const built = buildBeamMesh(withEntity(doc, barId, change), request);
      return 'code' in built ? built.code : 'ok';
    };
    expect(refused({ rotation: [0, 0, 0.5] })).toBe('FEA_BEAM_AXIS_INVALID');
    // turned a quarter about z: the stored axis now runs along the 10 mm side
    expect(refused({ rotation: [0, 0, Math.PI / 2] })).toBe('FEA_BEAM_NOT_SLENDER');
    expect(refused({ kind: 'sphere', radius: 5 })).toBe('FEA_BEAM_NOT_PRISM');
    const entity = doc.entities[barId] as Entity;
    const part = caseOf(doc, analysisId).parts[barId];
    if (part?.kind !== 'beam') throw new Error('fixture');
    expect(beamFrameOf(entity, { ...part, sectionFrom: 'given', orientation: [1, 0, 0] })).toMatchObject({
      code: 'FEA_BEAM_ORIENTATION_INVALID',
    });
  });

  it('refuses a second beam part at mesh time', () => {
    const { doc, analysisId } = ready();
    const second = execute2(doc);
    const request = meshRequest(second, analysisId);
    if ('code' in request) throw new Error(request.message);
    expect(buildBeamMesh(second, request)).toMatchObject({ code: 'FEA_BEAM_MULTIPLE_UNSUPPORTED' });
  });

  it('does not estimate tetrahedra for a beam case (a long fine beam is not too large)', () => {
    const { doc, analysisId } = ready();
    const fine = must(doc, 'set_mesh_controls', { analysisId, globalSize: 0.5 });
    expect(beamMeshOf(fine, analysisId).mesh.blocks[0]?.elements).toHaveLength(200);
    expect('code' in meshRequest(fine, analysisId)).toBe(false);
  });
});

function execute2(doc: CadDocument): CadDocument {
  const first = Object.keys(doc.entities)[0] ?? '';
  const analysisId = doc.analysis?.caseOrder[0] ?? '';
  const part = doc.analysis?.cases[analysisId]?.parts[first];
  if (doc.analysis === undefined || part === undefined) throw new Error('fixture');
  const analysisCase = doc.analysis.cases[analysisId];
  if (analysisCase === undefined) throw new Error('fixture');
  return {
    ...doc,
    entities: { ...doc.entities, other: { ...doc.entities[first], id: 'other' } as Entity },
    analysis: {
      ...doc.analysis,
      cases: { ...doc.analysis.cases, [analysisId]: { ...analysisCase, parts: { ...analysisCase.parts, other: part } } },
    },
  };
}

describe('edge, point and probe targets of a beam', () => {
  it('an edge point away from the ends selects every node (nearest edge = a long edge); on an end-face edge the end node; a point target the nearest node', () => {
    const { doc, barId, analysisId } = (() => {
      const bar = barDocument();
      return { ...bar, doc: supportsAndLoad(bar.doc, bar.analysisId, bar.barId) };
    })();
    const nodesOf = (target: Record<string, unknown>): readonly number[] => {
      const loaded = must(doc, 'add_fea_load', {
        analysisId,
        name: 'e',
        kind: 'force',
        vector: [0, 0, 1],
        target: { entityId: barId, ...target },
      });
      const sets = Object.entries(beamMeshOf(loaded, analysisId).mesh.nodeSets).filter(([key]) => key.startsWith('L_'));
      return sets.at(-1)?.[1] ?? [];
    };
    expect(nodesOf({ edgesNear: [[40, 10, 20]] })).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(nodesOf({ edgesNear: [[100, 10, 12]] })).toEqual([9]);
    expect(nodesOf({ edgesNear: [[40, 9.9, 19.9]] })).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(nodesOf({ edgesNear: [[50, 10, 10]] })).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(nodesOf({ edgesNear: [[1, 10, 10]] })).toEqual([1]);
    expect(nodesOf({ edgesNear: [[99, 10, 10]] })).toEqual([9]);
    expect(nodesOf({ edgesNear: [[0.5, 10, 20]] })).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(nodesOf({ pointsNear: [[40, 10, 20]] })).toEqual([4]);
    const tie = must(doc, 'add_fea_load', {
      analysisId,
      name: 't',
      kind: 'force',
      vector: [0, 0, 1],
      target: { entityId: barId, edgesNear: [[0.003, 10, 20]] },
    });
    const asked = meshRequest(tie, analysisId);
    if ('code' in asked) throw new Error(asked.message);
    expect(buildBeamMesh(tie, asked)).toMatchObject({ code: 'FEA_TARGET_AMBIGUOUS' });
  });
});

describe('edge target of a slender bar', () => {
  it('keeps its end-face edges: the tie band is capped by the section, not only the length (6000 x 10 x 10)', () => {
    const bar = barDocument({}, 'modal');
    const slender = withEntity(bar.doc, bar.barId, { size: [6000, 10, 10], position: [3000, 5, 5] });
    const request = (point: readonly [number, number, number]): ReturnType<typeof buildBeamMesh> => {
      const loaded = must(slender, 'add_fea_load', {
        analysisId: bar.analysisId,
        name: 'e',
        kind: 'force',
        vector: [0, 0, 1],
        target: { entityId: bar.barId, edgesNear: [point] },
      });
      const asked = meshRequest(loaded, bar.analysisId);
      if ('code' in asked) throw new Error(asked.message);
      return buildBeamMesh(loaded, asked);
    };
    const endEdge = request([0, 5, 10]);
    if ('code' in endEdge) throw new Error(endEdge.message);
    expect(Object.entries(endEdge.mesh.nodeSets).find(([key]) => key.startsWith('L_'))?.[1]).toEqual([1]);
    const outside = request([3000, 30, 30]);
    expect(outside).toMatchObject({ code: 'FEA_TARGET_UNRESOLVED' });
    expect('message' in outside ? outside.message : '').not.toContain('round section');
  });
});

describe('edge target of a round section', () => {
  it('is refused by name away from the ends (a cylinder has no long edge) and resolves on the end rim', () => {
    const bar = barDocument({}, 'static', 'cylinder');
    const request = (target: Record<string, unknown>): ReturnType<typeof buildBeamMesh> => {
      const loaded = must(bar.doc, 'add_fea_load', {
        analysisId: bar.analysisId,
        name: 'e',
        kind: 'force',
        vector: [0, 0, 1],
        target: { entityId: bar.barId, ...target },
      });
      const asked = meshRequest(loaded, bar.analysisId);
      if ('code' in asked) throw new Error(asked.message);
      return buildBeamMesh(loaded, asked);
    };
    const refused = request({ edgesNear: [[50, 5, 0]] });
    expect(refused).toMatchObject({ code: 'FEA_TARGET_UNRESOLVED' });
    expect('message' in refused ? refused.message : '').toContain('a round section has no long edge');
    expect(request({ edgesNear: [[100, 5, 0]] })).toHaveProperty('mesh');
  });
});

describe('a given section turns with the part; refusals at result and deck time', () => {
  const given = (): ReturnType<typeof barDocument> => {
    const bar = barDocument({}, 'modal');
    return {
      ...bar,
      doc: must(bar.doc, 'set_part_idealization', {
        analysisId: bar.analysisId,
        entityId: bar.barId,
        idealization: 'beam',
        beamSection: { kind: 'rect', width: 6, height: 4 },
        beamOrientation: [0, 0, 1],
      }),
    };
  };

  it('stores the 1-axis in the local frame: a part turned a quarter about its axis turns the written direction', () => {
    const { doc, barId, analysisId } = given();
    expect(caseOf(doc, analysisId).parts[barId]).toMatchObject({ sectionFrom: 'given', orientation: [0, 0, 1] });
    expect(deckOf(doc, analysisId)).toContain('SECTION=RECT\n6, 4\n0, 0, 1\n');
    expect(deckOf(withEntity(doc, barId, { rotation: [Math.PI / 2, 0, 0] }), analysisId)).toContain('SECTION=RECT\n6, 4\n0, -1, 0\n');
    const turned = must(withEntity(doc, barId, { rotation: [Math.PI / 2, 0, 0] }), 'set_part_idealization', {
      analysisId,
      entityId: barId,
      idealization: 'beam',
      beamSection: { kind: 'rect', width: 6, height: 4 },
      beamOrientation: [0, 1, 0],
    });
    // world +y is local -z of the part turned +90 degrees about x
    expect(caseOf(turned, analysisId).parts[barId]).toMatchObject({ orientation: [0, 0, -1] });
  });

  it('refuses a result read for a part turned off its axis, and a deck section for such a part or a missing entity', () => {
    const { doc, barId, analysisId } = given();
    const { mesh } = beamMeshOf(doc, analysisId);
    const steps: FeResultsArtifact['steps'] = [{ step: 1, time: 1, fields: {} }];
    const off = withEntity(doc, barId, { rotation: [0, 0, 0.5] });
    expect(mapBeamResults(off, analysisId, mesh, steps, frdNodes([]))).toMatchObject({ code: 'FEA_BEAM_RESULTS_UNMAPPED' });
    const ctx = buildDeckContext(off, analysisId, mesh);
    if (ctx === null) throw new Error('context');
    expect(beamSectionCards(ctx, barId)).toMatchObject({ code: 'FEA_BEAM_AXIS_INVALID', ids: [barId] });
    const gone = buildDeckContext({ ...doc, entities: {} }, analysisId, mesh);
    if (gone === null) throw new Error('context');
    expect(beamSectionCards(gone, barId)).toMatchObject({ code: 'FEA_PART_INVALID' });
    expect(beamSectionCards(ctx, 'ghost')).toBeNull();
  });
});

describe('beamLineWeights', () => {
  it('shares a whole-line target by shape-function integrals and is null for part of a line or other meshes', () => {
    const bar = barDocument({}, 'modal');
    const sized = must(bar.doc, 'set_mesh_controls', { analysisId: bar.analysisId, globalSize: 25, order: 2 });
    const { mesh } = beamMeshOf(sized, bar.analysisId);
    const all = mesh.nodes.map(([id]) => id);
    const shares = beamLineWeights(mesh, all);
    expect([...(shares?.values() ?? [])].reduce((sum, value) => sum + value, 0)).toBeCloseTo(1, 12);
    expect(shares?.get(1)).toBeCloseTo(1 / 24, 12);
    expect(beamLineWeights(mesh, all.slice(0, 3))).toBeNull();
    expect(beamLineWeights(mesh, [...all, 99])).toBeNull();
    expect(beamLineWeights({ ...mesh, blocks: [{ type: 'C3D4', entityId: 'x', elements: [[1, 1, 2, 3, 4]] }] }, all)).toBeNull();
    expect(beamLineWeights({ ...mesh, blocks: [{ type: 'B31', entityId: 'x', elements: [[1, 1, 99]] }] }, [1, 99])).toBeNull();
  });

  it('weights a tip-line moment like a force: consistent shares on dofs 4-6', () => {
    const bar = barDocument({}, 'static');
    const doc = must(supportsAndLoad(bar.doc, bar.analysisId, bar.barId), 'add_fea_load', {
      analysisId: bar.analysisId,
      name: 'm',
      kind: 'moment',
      vector: [0, 0, 24],
      target: { entityId: bar.barId, edgesNear: [[40, 10, 20]] },
    });
    const text = deckOf(doc, bar.analysisId);
    expect(text).toContain('1, 6, 1\n2, 6, 4\n3, 6, 2\n');
  });
});

describe('beam result mapping tolerances and several parts', () => {
  const corners = (x: number, y: number, z: number): [number, number, number][] => [
    [x, y - 5, z - 10],
    [x, y + 5, z - 10],
    [x, y + 5, z + 10],
    [x, y - 5, z + 10],
  ];

  it('gives each bar its own values when two parallel bars lie 2 mm apart (the old reach circle mixed them)', () => {
    const { doc, barId, analysisId } = barDocument({}, 'static');
    const loaded = supportsAndLoad(doc, analysisId, barId);
    const { mesh: first } = beamMeshOf(must(loaded, 'set_mesh_controls', { analysisId, globalSize: 50, order: 1 }), analysisId);
    // bar 2: the same box 12 mm further in y (section y 12..22), nodes 101.., elements 101..
    const second: FeMeshArtifact = {
      ...first,
      nodes: first.nodes.map(([id, x, y, z]) => [id + 100, x, y + 12, z]),
      blocks: first.blocks.map((block) => ({
        ...block,
        entityId: 'other',
        elements: block.elements.map(([id, ...ids]) => [(id ?? 0) + 100, ...ids.map((n) => n + 100)]),
      })),
    };
    const mesh: FeMeshArtifact = { ...first, nodes: [...first.nodes, ...second.nodes], blocks: [...first.blocks, ...second.blocks] };
    const part = caseOf(loaded, analysisId).parts[barId];
    const entity = loaded.entities;
    const two: CadDocument = {
      ...loaded,
      entities: { ...entity, other: { ...entity[barId], id: 'other', position: [50, 17, 10] } as Entity },
      analysis: {
        ...(loaded.analysis as NonNullable<CadDocument['analysis']>),
        cases: {
          ...loaded.analysis?.cases,
          [analysisId]: { ...caseOf(loaded, analysisId), parts: { [barId]: part, other: part } } as never,
        },
        caseOrder: [analysisId],
      },
    };
    const expanded: [number, number, number, number][] = [];
    const disp: Record<string, number[]> = {};
    let id = 1000;
    for (const [bar, y] of [
      [1, 5],
      [2, 17],
    ] as const)
      for (const x of [0, 50, 100])
        for (const [cx, cy, cz] of corners(x, y, 10)) {
          id += 1;
          expanded.push([id, cx, cy, cz]);
          disp[String(id)] = [0, -bar, 0];
        }
    const steps: FeResultsArtifact['steps'] = [{ step: 1, time: 1, fields: { DISP: { components: ['D1', 'D2', 'D3'], values: disp } } }];
    const mapped = mapBeamResults(two, analysisId, mesh, steps, frdNodes(expanded));
    if ('code' in mapped) throw new Error(mapped.message);
    const values = mapped.steps[0]?.fields['DISP']?.values ?? {};
    expect(first.nodes.map(([n]) => values[String(n)]?.[1])).toEqual([-1, -1, -1]);
    expect(second.nodes.map(([n]) => values[String(n)]?.[1])).toEqual([-2, -2, -2]);
  });

  it('maps a beam 20 m from the origin although the .frd keeps 6 significant digits', () => {
    const bar = barDocument({}, 'modal');
    const far = withEntity(bar.doc, bar.barId, { position: [20050, 5, 10] });
    const coarse = must(far, 'set_mesh_controls', { analysisId: bar.analysisId, globalSize: 33.3333, order: 2 });
    const { mesh } = beamMeshOf(coarse, bar.analysisId);
    const expanded: [number, number, number, number][] = [];
    const disp: Record<string, number[]> = {};
    let id = 5000;
    for (const [, x, y, z] of mesh.nodes)
      for (const [cx, cy, cz] of corners(x, y, z)) {
        id += 1;
        expanded.push([id, cx, cy, cz]);
        disp[String(id)] = [0, -1, 0];
      }
    const steps: FeResultsArtifact['steps'] = [{ step: 1, time: 1, fields: { DISP: { components: ['D1', 'D2', 'D3'], values: disp } } }];
    const mapped = mapBeamResults(coarse, bar.analysisId, mesh, steps, frdNodes(expanded));
    if ('code' in mapped) throw new Error(mapped.message);
    expect(Object.keys(mapped.steps[0]?.fields['DISP']?.values ?? {})).toHaveLength(mesh.nodes.length);
  });
});
