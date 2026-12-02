/** Beam mesh (llull's own line mesher), target resolution, the CalculiX deck, the BDF refusal and the expanded-node result mapping. */

import { describe, expect, it } from 'vitest';
import type { FeResultsArtifact } from '@core/model/analysis';
import type { CadDocument } from '@core/model/types';
import { buildBeamMesh, isBeamCase } from '@cae/beam/mesh';
import { mapBeamResults } from '@cae/beam/results';
import { writeBdf } from '@cae/decks/bdfWriter';
import { writeInp } from '@cae/decks/inpWriter';
import { meshRequest, type MeshRequest } from '@cae/hash/meshRequest';
import { meshSummary } from '@cae/results/summary';
import { writeVtu } from '@cae/results/vtuWriter';
import { barDocument, beamMeshOf, frdNodes, must, supportsAndLoad, type Bar } from './beamFixtures';

const ready = (beam: Record<string, unknown> | null = {}, geometry: 'box' | 'cylinder' = 'box', analysisType = 'static'): Bar => {
  const bar = barDocument(beam, analysisType, geometry);
  const doc = geometry === 'box' ? supportsAndLoad(bar.doc, bar.analysisId, bar.barId) : bar.doc;
  return { ...bar, doc };
};

describe('beam line mesh', () => {
  it('writes ceil(length / globalSize) B32 elements with mid nodes and resolves end-face targets to the end nodes', () => {
    const { doc, analysisId, barId } = ready();
    expect(isBeamCase(doc, analysisId)).toBe(true);
    const { mesh, warnings } = beamMeshOf(doc, analysisId);
    expect(warnings).toEqual([]);
    expect(mesh.mesher).toBe('llull-beam');
    expect(mesh.nodes).toHaveLength(9);
    expect(mesh.nodes[0]).toEqual([1, 0, 5, 10]);
    expect(mesh.nodes[8]).toEqual([9, 100, 5, 10]);
    expect(mesh.blocks).toEqual([
      {
        type: 'B32',
        entityId: barId,
        elements: [
          [1, 1, 2, 3],
          [2, 3, 4, 5],
          [3, 5, 6, 7],
          [4, 7, 8, 9],
        ],
      },
    ]);
    expect(Object.values(mesh.nodeSets)).toEqual([[1], [9]]);
    expect(mesh.faceSets).toEqual({});
    expect(Object.values(mesh.targets)).toEqual([{ residual: 0 }, { residual: 0 }]);
  });

  it('meshes order 1 as B31 and a circular section as B32 with a warning', () => {
    const { doc, analysisId } = ready();
    const first = must(doc, 'set_mesh_controls', { analysisId, globalSize: 50, order: 1 });
    expect(beamMeshOf(first, analysisId).mesh.blocks[0]).toMatchObject({
      type: 'B31',
      elements: [
        [1, 1, 2],
        [2, 2, 3],
      ],
    });
    const round = ready({}, 'cylinder');
    const meshed = must(round.doc, 'set_mesh_controls', { analysisId: round.analysisId, globalSize: 50, order: 1 });
    const { mesh, warnings } = beamMeshOf(meshed, round.analysisId);
    expect(mesh.blocks[0]?.type).toBe('B32');
    expect(warnings[0]).toContain('circ sections need quadratic elements');
    expect(mesh.nodes.every((node) => node.every((value) => value === 0 || Math.abs(value) > 1e-9))).toBe(true);
  });

  it('maps edge, point and probe targets to the nearest node and refuses points that are not on the beam', () => {
    const { doc, analysisId, barId } = ready();
    let next = must(doc, 'add_result_probe', { analysisId, name: 'mid', point: [50, 5, 10], quantity: 'u_y' });
    next = must(next, 'add_fea_load', {
      analysisId,
      name: 'pt',
      kind: 'force',
      vector: [0, 0, 1],
      target: {
        entityId: barId,
        pointsNear: [
          [30, 5, 10],
          [100, 10, 20],
        ],
      },
    });
    const { mesh } = beamMeshOf(next, analysisId);
    const sets = Object.entries(mesh.nodeSets);
    expect(sets.find(([key]) => key.startsWith('P_'))?.[1]).toEqual([5]);
    expect(sets.filter(([key]) => key.startsWith('L_')).map(([, nodes]) => nodes)).toEqual([[9], [3, 9]]);

    const outside = must(doc, 'add_result_probe', { analysisId, name: 'off', point: [50, 80, 10], quantity: 'u_y' });
    const request = meshRequest(outside, analysisId);
    if ('code' in request) throw new Error('request');
    expect(buildBeamMesh(outside, request)).toMatchObject({ code: 'FEA_TARGET_UNRESOLVED' });
    const side = must(doc, 'add_fea_load', {
      analysisId,
      name: 'side',
      kind: 'force',
      vector: [0, 0, 1],
      target: { entityId: barId, facesNear: [[50, 5, 20]] },
    });
    const sideRequest = meshRequest(side, analysisId);
    if ('code' in sideRequest) throw new Error('request');
    const refused = buildBeamMesh(side, sideRequest);
    expect(refused).toMatchObject({ code: 'FEA_TARGET_UNRESOLVED' });
    expect('message' in refused ? refused.message : '').toContain('not on an end face');
  });

  it('refuses plane targets, other entities, oversized beams and a part that moved off its axis; warns on refinements', () => {
    const { doc, analysisId, barId } = ready();
    const outcome = (next: CadDocument, edit: (request: MeshRequest) => MeshRequest = (request) => request): string => {
      const request = meshRequest(next, analysisId);
      if ('code' in request) return request.code;
      const built = buildBeamMesh(next, edit(request));
      return 'code' in built ? built.code : 'ok';
    };
    const plane = { key: 'L_x', entityId: barId, intersectPlane: { point: [50, 0, 0] as const, normal: [1, 0, 0] as const } };
    expect(outcome(doc, (request) => ({ ...request, targets: [plane] }))).toBe('FEA_TARGET_UNRESOLVED');
    expect(outcome(doc, (request) => ({ ...request, targets: [{ key: 'L_x', entityId: 'ghost', pointsNear: [[0, 5, 10]] }] }))).toBe(
      'FEA_TARGET_UNRESOLVED',
    );
    expect(outcome(doc, (request) => ({ ...request, targets: [{ key: 'L_x', entityId: barId }] }))).toBe('FEA_TARGET_UNRESOLVED');
    expect(outcome(doc, (request) => ({ ...request, entityIds: ['ghost'] }))).toBe('FEA_PART_INVALID');
    expect(outcome(must(doc, 'set_mesh_controls', { analysisId, globalSize: 0.001 }))).toBe('FEA_MESH_TOO_LARGE');
    const rotated = { ...doc, entities: { ...doc.entities, [barId]: { ...doc.entities[barId], rotation: [0, 0, 0.5] } } } as CadDocument;
    expect(outcome(rotated)).toBe('FEA_BEAM_AXIS_INVALID');
    const refined = must(doc, 'set_mesh_controls', {
      analysisId,
      refinements: [{ target: { entityId: barId, pointsNear: [[0, 5, 10]] }, size: 5 }],
    });
    expect(beamMeshOf(refined, analysisId).warnings[0]).toContain('refinements are ignored');
  });

  it('flags a beam with fewer than 2 elements in the mesh summary', () => {
    const { doc, analysisId } = ready();
    const coarse = must(doc, 'set_mesh_controls', { analysisId, globalSize: 500 });
    const { mesh } = beamMeshOf(coarse, analysisId);
    expect(mesh.blocks[0]?.elements).toHaveLength(1);
    expect(meshSummary(mesh, 'h').warnings[0]).toContain('FEA_MESH_ADEQUACY: beam');
    expect(meshSummary(beamMeshOf(doc, analysisId).mesh, 'h').warnings).toEqual([]);
  });

  it('exports the line as VTK edge cells (quadratic edge ends first)', () => {
    const { doc, analysisId } = ready();
    const { mesh } = beamMeshOf(doc, analysisId);
    const vtu = writeVtu(mesh, null, 'ascii').text;
    expect(vtu).toContain('21');
    expect(vtu).toMatch(/connectivity[\s\S]*0 2 1 2 4 3/);
  });
});

describe('beam deck', () => {
  it('writes B32 elements, *BEAM SECTION (RECT width, height + 1-axis), fixed on dofs 1-6 and the load', () => {
    const { doc, analysisId } = ready();
    const { mesh } = beamMeshOf(doc, analysisId);
    const written = writeInp(doc, analysisId, mesh);
    if ('code' in written) throw new Error(written.message);
    const { text } = written;
    expect(text).toContain('*ELEMENT, TYPE=B32, ELSET=P_box_1_1');
    expect(text).toContain('*BEAM SECTION, ELSET=P_box_1_1, MATERIAL=M_1, SECTION=RECT\n20, 10\n0, 0, 1\n');
    expect(text).toMatch(/\*BOUNDARY, OP=NEW\nC_\w+, 1, 6\n/);
    expect(text).toContain('*CLOAD, OP=NEW\n9, 2, -100');
    expect(text).not.toContain('*SOLID SECTION');
  });

  it('writes CIRC with the diameter, PIPE as B32R with the outer radius and wall, and B31 for order 1 rectangles', () => {
    const round = ready({}, 'cylinder');
    const withLoads = supportsAndLoadCylinder(round);
    const circ = writeInp(withLoads.doc, withLoads.analysisId, beamMeshOf(withLoads.doc, withLoads.analysisId).mesh);
    expect('text' in circ ? circ.text : circ.message).toContain('SECTION=CIRC\n10\n');
    const pipe = must(withLoads.doc, 'set_part_idealization', {
      analysisId: withLoads.analysisId,
      entityId: withLoads.barId,
      idealization: 'beam',
      beamSection: { kind: 'pipe', outerDiameter: 10, wallThickness: 1 },
    });
    const text = writeInp(pipe, withLoads.analysisId, beamMeshOf(pipe, withLoads.analysisId).mesh);
    expect('text' in text ? text.text : text.message).toContain('*ELEMENT, TYPE=B32R');
    expect('text' in text ? text.text : '').toContain('SECTION=PIPE\n5, 1\n');
    const { doc, analysisId } = ready();
    const first = must(doc, 'set_mesh_controls', { analysisId, order: 1 });
    const linear = writeInp(first, analysisId, beamMeshOf(first, analysisId).mesh);
    expect('text' in linear ? linear.text : linear.message).toContain('*ELEMENT, TYPE=B31');
  });

  it('applies moments on the rotational dofs, accepts rotational displacement dofs, and refuses pressure and symmetry', () => {
    const { doc, analysisId, barId } = ready();
    const solve = (next: typeof doc): string => {
      const { mesh } = beamMeshOf(next, analysisId);
      const written = writeInp(next, analysisId, mesh);
      return 'text' in written ? written.text : `${written.code}: ${written.message}`;
    };
    const moment = must(doc, 'add_fea_load', {
      analysisId,
      name: 'm',
      kind: 'moment',
      vector: [0, 0, 500],
      target: { entityId: barId, facesNear: [[100, 5, 10]] },
    });
    expect(solve(moment)).toContain('9, 6, 500');
    const rotation = must(doc, 'add_fea_constraint', {
      analysisId,
      name: 'twist',
      kind: 'displacement',
      dofs: { uy: 0, rz: 0.01 },
      target: { entityId: barId, facesNear: [[100, 5, 10]] },
    });
    expect(solve(rotation)).toMatch(/, 6, 6, 0\.01/);
    const pressure = must(doc, 'add_fea_load', {
      analysisId,
      name: 'p',
      kind: 'pressure',
      magnitude: 1,
      target: { entityId: barId, facesNear: [[100, 5, 10]] },
    });
    expect(solve(pressure)).toContain('FEA_LOAD_INVALID: pressure');
    const remote = must(doc, 'add_fea_load', {
      analysisId,
      name: 'remote',
      kind: 'force',
      vector: [0, 1, 0],
      referencePoint: [100, 5, 40],
      target: { entityId: barId, facesNear: [[100, 5, 10]] },
    });
    expect(solve(remote)).toContain('FEA_LOAD_INVALID: force');
    expect(solve(remote)).toContain('remote force (referencePoint) is not built for beam parts');
    const symmetry = must(doc, 'add_fea_constraint', {
      analysisId,
      name: 'sym',
      kind: 'symmetry',
      target: { entityId: barId, facesNear: [[100, 5, 10]] },
    });
    expect(solve(symmetry)).toContain('FEA_CONSTRAINT_INVALID: symmetry');
    const pinned = must(doc, 'add_fea_constraint', {
      analysisId,
      name: 'pin',
      kind: 'pinned',
      target: { entityId: barId, facesNear: [[100, 5, 10]] },
    });
    expect(solve(pinned)).toMatch(/, 1, 3/);
  });

  it('keeps beam modal analyses writable and refuses a stale mesh', () => {
    const { doc, analysisId } = ready({}, 'box', 'modal');
    const { mesh } = beamMeshOf(doc, analysisId);
    const written = writeInp(doc, analysisId, mesh);
    expect('text' in written ? written.text : written.message).toContain('*FREQUENCY');
    const moved = must(doc, 'set_mesh_controls', { analysisId, globalSize: 40 });
    expect(writeInp(moved, analysisId, mesh)).toMatchObject({ code: 'FEA_MESH_STALE' });
  });

  it('has no Nastran form: the BDF writer refuses beams by name', () => {
    const { doc, analysisId } = ready();
    const { mesh } = beamMeshOf(doc, analysisId);
    const bdf = writeBdf(doc, analysisId, mesh);
    expect(bdf).toMatchObject({ code: 'FEA_BDF_UNSUPPORTED' });
    expect('message' in bdf ? bdf.message : '').toContain('CBAR');
  });
});

function supportsAndLoadCylinder(bar: Bar): Bar {
  let doc = must(bar.doc, 'add_fea_constraint', {
    analysisId: bar.analysisId,
    name: 'fix',
    kind: 'fixed',
    target: { entityId: bar.barId, facesNear: [[0, 0, 0]] },
  });
  doc = must(doc, 'add_fea_load', {
    analysisId: bar.analysisId,
    name: 'tip',
    kind: 'force',
    vector: [0, -10, 0],
    target: { entityId: bar.barId, facesNear: [[100, 0, 0]] },
  });
  return { ...bar, doc: must(doc, 'set_mesh_controls', { analysisId: bar.analysisId, globalSize: 50, order: 2 }) };
}

describe('beam line load', () => {
  it('spreads an edge force with the consistent shape-function shares of the line (B32 1/6, 4/6, 1/6; B31 1/2, 1/2)', () => {
    const { doc, analysisId, barId } = ready();
    const edge = must(doc, 'add_fea_load', {
      analysisId,
      name: 'edge',
      kind: 'force',
      vector: [0, 0, 6],
      target: { entityId: barId, edgesNear: [[40, 10, 20]] },
    });
    const { mesh } = beamMeshOf(edge, analysisId);
    const written = writeInp(edge, analysisId, mesh);
    const text = 'text' in written ? written.text : written.message;
    expect(text).toContain('1, 3, 0.25\n2, 3, 1\n3, 3, 0.5\n');
    const linear = must(edge, 'set_mesh_controls', { analysisId, order: 1 });
    const linearWritten = writeInp(linear, analysisId, beamMeshOf(linear, analysisId).mesh);
    expect('text' in linearWritten ? linearWritten.text : '').toContain('1, 3, 0.75\n2, 3, 1.5\n');
    const partial = must(doc, 'add_fea_load', {
      analysisId,
      name: 'partial',
      kind: 'force',
      vector: [0, 0, 8],
      target: {
        entityId: barId,
        pointsNear: [
          [0, 5, 10],
          [100, 5, 10],
        ],
      },
    });
    const split = writeInp(partial, analysisId, beamMeshOf(partial, analysisId).mesh);
    expect('text' in split ? split.text : '').toContain('1, 3, 4\n');
  });
});

describe('beam results', () => {
  it('maps the expanded section nodes back to the beam nodes: mean displacement, peak von Mises stress', () => {
    const { doc, analysisId } = ready({}, 'box');
    const coarse = must(doc, 'set_mesh_controls', { analysisId, globalSize: 50, order: 1 });
    const { mesh } = beamMeshOf(coarse, analysisId);
    // beam nodes 1..3 at x = 0, 50, 100 (y = 5, z = 10); expanded nodes 11.. in the section plane: the four corners of the 20 x 10 section
    const expanded: [number, number, number, number][] = [];
    const disp: Record<string, number[]> = {};
    const stress: Record<string, number[]> = {};
    let id = 10;
    for (const [station, x] of [0, 50, 100].entries())
      for (const [dy, dz] of [
        [-5, -10],
        [5, -10],
        [5, 10],
        [-5, 10],
      ] as const) {
        id += 1;
        expanded.push([id, x, 5 + dy, 10 + dz]);
        disp[String(id)] = [0, -station - (dz > 0 ? 0.1 : -0.1), dy / 100];
        stress[String(id)] = [dz * station, 0, 0, 0, 0, 0];
      }
    const frd = frdNodes(expanded);
    const steps: FeResultsArtifact['steps'] = [
      {
        step: 1,
        time: 1,
        fields: {
          DISP: { components: ['D1', 'D2', 'D3'], values: disp },
          TOSTRAIN: { components: ['E1'], values: { ...Object.fromEntries(expanded.map(([n]) => [String(n), [2]])), '999': [5] } },
          STRESS: { components: ['SXX', 'SYY', 'SZZ', 'SXY', 'SYZ', 'SZX'], values: stress },
        },
      },
    ];
    const mapped = mapBeamResults(coarse, analysisId, mesh, steps, frd);
    if ('code' in mapped) throw new Error(mapped.message);
    const fields = mapped.steps[0]?.fields;
    expect(Object.keys(fields?.['DISP']?.values ?? {}).sort()).toEqual(['1', '2', '3']);
    expect(fields?.['DISP']?.values['2']?.[1]).toBeCloseTo(-1, 12);
    expect(fields?.['DISP']?.values['3']?.[2]).toBeCloseTo(0, 12);
    expect(fields?.['TOSTRAIN']?.values['2']).toEqual([2]);
    expect(Object.keys(fields?.['TOSTRAIN']?.values ?? {}).sort()).toEqual(['1', '2', '3']);
    expect(Math.abs(fields?.['STRESS']?.values['3']?.[0] ?? 0)).toBe(20);
    expect(fields?.['STRESS']?.values['1']?.[0]).toBeCloseTo(0, 12);
  });

  it('keeps steps without beams, keeps values under a beam node own number, and refuses beam nodes it cannot find', () => {
    const solid = barDocument(null);
    const steps: FeResultsArtifact['steps'] = [{ step: 1, time: 1, fields: {} }];
    const { doc, analysisId } = ready();
    const { mesh } = beamMeshOf(doc, analysisId);
    expect(mapBeamResults(solid.doc, solid.analysisId, mesh, steps, '')).toEqual({ steps });
    expect(mapBeamResults(doc, 'nope', mesh, steps, '')).toEqual({ steps });
    const missing = mapBeamResults(doc, analysisId, mesh, steps, frdNodes([]));
    expect(missing).toMatchObject({ code: 'FEA_BEAM_RESULTS_UNMAPPED' });
    const own: FeResultsArtifact['steps'] = [
      {
        step: 1,
        time: 1,
        fields: { DISP: { components: ['D1', 'D2', 'D3'], values: Object.fromEntries(mesh.nodes.map(([n]) => [String(n), [n, 0, 0]])) } },
      },
    ];
    const kept = mapBeamResults(doc, analysisId, mesh, own, frdNodes([]));
    expect('steps' in kept ? kept.steps[0]?.fields['DISP']?.values['4'] : null).toEqual([4, 0, 0]);
  });
});
