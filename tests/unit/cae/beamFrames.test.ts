/** Beam frames (several beam parts, rigid joints, T-splits), the supported-structure check, per-length line loads and the result mapper on joined parts. */

import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import type { FeResultsArtifact } from '@core/model/analysis';
import type { CadDocument } from '@core/model/types';
import { buildBeamMesh } from '@cae/beam/mesh';
import { mapBeamResults } from '@cae/beam/results';
import { writeInp } from '@cae/decks/inpWriter';
import { meshRequest } from '@cae/hash/meshRequest';
import { barDocument, beamMeshOf, caseOf, frdNodes, must, supportsAndLoad } from './beamFixtures';

/** The fixture bar (axis (0,5,10) -> (100,5,10), section 20 x 10) plus a 10 x 10 x 100 post whose axis starts at (`x` + `gap`, 5, 10) and rises along z; returns the post id. */
function withPost(doc: CadDocument, analysisId: string, x: number, gap = 0): { doc: CadDocument; postId: string } {
  const made = execute(doc, 'add_box', { size: [10, 10, 100], position: [x + gap - 5, 0, 10], anchor: 'min' });
  const postId = made.affected[0] ?? '';
  let next = must(made.document, 'assign_material', { materialName: 'steel', entityIds: [postId] });
  next = must(next, 'set_part_idealization', { analysisId, entityId: postId, idealization: 'beam' });
  return { doc: next, postId };
}

const refusal = (doc: CadDocument, analysisId: string): { code: string; message: string } | null => {
  const request = meshRequest(doc, analysisId);
  if ('code' in request) return request;
  const built = buildBeamMesh(doc, request);
  return 'code' in built ? built : null;
};

const PINNED_FRAME_LINES = [
  '*BEAM SECTION, ELSET=P_box_1_1, MATERIAL=M_1, SECTION=RECT',
  '20, 10',
  '-0.0299865091057, 0, 0.999550303522',
  '*BEAM SECTION, ELSET=P_box_11_1, MATERIAL=M_1, SECTION=RECT',
  '10, 10',
  '1, 0, 0',
];

describe('beam frames: joints', () => {
  it('a clamped beam node also keeps from turning: a modal deck asks for no rigid-body modes on top of the wanted ones', () => {
    const bar = barDocument({}, 'modal');
    const doc = must(bar.doc, 'add_fea_constraint', {
      analysisId: bar.analysisId,
      name: 'root',
      kind: 'fixed',
      target: { entityId: bar.barId, facesNear: [[0, 5, 10]] },
    });
    const deck = writeInp(doc, bar.analysisId, beamMeshOf(doc, bar.analysisId).mesh);
    expect('text' in deck ? deck.text : deck.message).toContain('*FREQUENCY\n6\n');
  });

  it('merges the end nodes that coincide (an L-frame): one shared rigid joint node, ids from 1, and states the tolerance and the joint', () => {
    const bar = barDocument({}, 'static');
    const { doc: framed } = withPost(supportsAndLoad(bar.doc, bar.analysisId, bar.barId), bar.analysisId, 100);
    const { mesh, notes, warnings } = beamMeshOf(framed, bar.analysisId);
    expect(mesh.nodes).toHaveLength(17);
    expect(mesh.nodes.map(([id]) => id)).toEqual(Array.from({ length: 17 }, (_, index) => index + 1));
    expect(mesh.blocks.map((block) => block.elements.length)).toEqual([4, 4]);
    expect(mesh.blocks[1]?.elements[0]).toEqual([5, 9, 10, 11]);
    expect(mesh.nodes[8]).toEqual([9, 100, 5, 10]);
    expect(warnings).toEqual([]);
    expect(notes[0]).toBe('joint tolerance 0.01 mm (0.001 of the smallest section depth)');
    expect(notes[1]).toBe(
      `1 rigid joint(s): node 9 at (100, 5, 10) mm joins ${bar.barId} + ${framed.order.find((id) => id !== bar.barId)}`,
    );
    expect(notes[2]).toContain('1 structure(s)');
  });

  it('splits a part at the end of another touching its interior (T-joint): the node is shared and an element boundary, segments mesh separately', () => {
    const bar = barDocument({}, 'static');
    const { doc: framed } = withPost(supportsAndLoad(bar.doc, bar.analysisId, bar.barId), bar.analysisId, 40);
    const { mesh, notes } = beamMeshOf(framed, bar.analysisId);
    const horizontal = mesh.blocks[0];
    // 0..40: ceil(40 / 25) = 2 elements, 40..100: ceil(60 / 25) = 3 elements
    expect(horizontal?.elements).toHaveLength(5);
    const node = mesh.nodes.find(([, x, y, z]) => x === 40 && y === 5 && z === 10);
    expect(node).toBeDefined();
    expect(horizontal?.elements.some((element) => element.at(-1) === node?.[0])).toBe(true);
    expect(mesh.blocks[1]?.elements[0]?.[1]).toBe(node?.[0]);
    expect(notes[1]).toContain('1 rigid joint(s): node');
    // targets resolve on the non-uniform line: the end of the bar, and a point near the split node
    expect(Object.values(mesh.nodeSets)).toEqual([[1], [horizontal?.elements.at(-1)?.at(-1) ?? 0]]);
  });

  it('joins an end within the joint tolerance, and by contact when it lies inside the other section (moved onto its axis, reported)', () => {
    const bar = barDocument({}, 'static');
    const supported = supportsAndLoad(bar.doc, bar.analysisId, bar.barId);
    const near = withPost(supported, bar.analysisId, 100, 0.005);
    expect(beamMeshOf(near.doc, bar.analysisId).mesh.nodes).toHaveLength(17);
    const touching = withPost(supported, bar.analysisId, 100, 0.5);
    const { mesh, notes } = beamMeshOf(touching.doc, bar.analysisId);
    // the bar is now 100.5 long: 5 elements of B32 (11 nodes) + 8 more of the post
    expect(mesh.nodes).toHaveLength(19);
    expect(mesh.nodes.filter(([, x]) => Math.abs(x - 100.5) < 1e-9).length).toBeGreaterThan(0);
    expect(notes.find((note) => note.startsWith('contact joint'))).toContain('moved 0.5 mm onto its axis (length of');
    expect(notes.find((note) => note.startsWith('contact joint'))).toContain('100 -> 100.5 mm');
  });

  it('refuses an end that just misses another part (inside one depth, outside the outline) and a separate unsupported structure, by name', () => {
    const bar = barDocument({}, 'static');
    const supported = supportsAndLoad(bar.doc, bar.analysisId, bar.barId);
    const miss = withPost(supported, bar.analysisId, 100, 7);
    const refused = refusal(miss.doc, bar.analysisId);
    expect(refused?.code).toBe('FEA_BEAM_JOINT_NEAR_MISS');
    expect(refused?.message).toContain('7 mm from');
    expect(refused?.message).toContain(bar.barId);
    const apart = withPost(supported, bar.analysisId, 100, 40);
    const floating = refusal(apart.doc, bar.analysisId);
    expect(floating?.code).toBe('FEA_BEAM_STRUCTURE_FLOATING');
    expect(floating?.message).toContain(apart.postId);
    expect(floating?.message).toContain('rigid-body motion(s) free');
  });

  it('names the free motions of a structure whose supports do not remove all 6 (a pinned end leaves rotations; a modal case is checked too)', () => {
    const bar = barDocument({}, 'static');
    const pinned = must(bar.doc, 'add_fea_constraint', {
      analysisId: bar.analysisId,
      name: 'pin',
      kind: 'pinned',
      target: { entityId: bar.barId, facesNear: [[0, 5, 10]] },
    });
    const refused = refusal(pinned, bar.analysisId);
    expect(refused?.code).toBe('FEA_BEAM_STRUCTURE_FLOATING');
    expect(refused?.message).toContain('3 rigid-body motion(s) free');
    expect(refused?.message).toContain('rotation about the axis along');
    const modal = barDocument({}, 'modal');
    const { doc: framed } = withPost(modal.doc, modal.analysisId, 100, 40);
    const rooted = must(framed, 'add_fea_constraint', {
      analysisId: modal.analysisId,
      name: 'fix',
      kind: 'fixed',
      target: { entityId: modal.barId, facesNear: [[0, 5, 10]] },
    });
    expect(refusal(rooted, modal.analysisId)?.code).toBe('FEA_BEAM_STRUCTURE_FLOATING');
    expect(refusal(framed, modal.analysisId)).toBeNull();
    const twoPins = must(pinned, 'add_fea_constraint', {
      analysisId: bar.analysisId,
      name: 'pin2',
      kind: 'displacement',
      dofs: { ux: 0, uy: 0, uz: 0, rx: 0, ry: 0, rz: 0 },
      target: { entityId: bar.barId, facesNear: [[100, 5, 10]] },
    });
    expect(refusal(twoPins, bar.analysisId)).toBeNull();
  });

  it('a per-length load whose point is not on the beam is refused at mesh time', () => {
    const bar = barDocument({}, 'static');
    const supported = supportsAndLoad(bar.doc, bar.analysisId, bar.barId);
    const far = lineLoad(supported, bar.analysisId, bar.barId, { target: { entityId: bar.barId, pointsNear: [[0, 500, 500]] } });
    expect(far.rejected).not.toBe(true);
    expect(refusal(far.document, bar.analysisId)?.code).toBe('FEA_TARGET_UNRESOLVED');
  });

  it('keeps parallel bars apart (no merge of interior nodes) and allows an unconnected structure in a modal case and a case without any support', () => {
    const modal = barDocument({}, 'modal');
    const { doc: two } = withPost(modal.doc, modal.analysisId, 100, 30);
    const { mesh, notes } = beamMeshOf(
      must(two, 'set_mesh_controls', { analysisId: modal.analysisId, globalSize: 25, order: 2 }),
      modal.analysisId,
    );
    expect(mesh.nodes).toHaveLength(18);
    expect(notes[1]).toBe('no joints (no beam ends meet)');
    expect(notes[2]).toContain('2 structure(s)');
    const unsupported = barDocument({}, 'static');
    const { doc: loose } = withPost(unsupported.doc, unsupported.analysisId, 100, 30);
    expect(
      refusal(must(loose, 'set_mesh_controls', { analysisId: unsupported.analysisId, globalSize: 25 }), unsupported.analysisId),
    ).toBeNull();
  });

  it('a single beam part has no joint notes', () => {
    const bar = barDocument({}, 'modal');
    expect(beamMeshOf(bar.doc, bar.analysisId).notes).toEqual([]);
  });
});

/** Another steel box as a beam part of the case; returns its id. */
function addBeam(doc: CadDocument, analysisId: string, size: number[], position: number[]): { doc: CadDocument; id: string } {
  const made = execute(doc, 'add_box', { size, position, anchor: 'min' });
  const id = made.affected[0] ?? '';
  const assigned = must(made.document, 'assign_material', { materialName: 'steel', entityIds: [id] });
  return { doc: must(assigned, 'set_part_idealization', { analysisId, entityId: id, idealization: 'beam' }), id };
}

const fixedAt = (doc: CadDocument, analysisId: string, entityId: string, point: number[]): CadDocument =>
  must(doc, 'add_fea_constraint', { analysisId, name: `fix ${entityId}`, kind: 'fixed', target: { entityId, facesNear: [point] } });

describe('beam frames: near misses, mover rule, tilted members', () => {
  it('a near miss is a named warning when every structure is held by its own supports, a refusal when one would float', () => {
    const bar = barDocument({}, 'static');
    const supported = supportsAndLoad(bar.doc, bar.analysisId, bar.barId);
    const post = withPost(supported, bar.analysisId, 100, 7);
    expect(refusal(post.doc, bar.analysisId)?.code).toBe('FEA_BEAM_JOINT_NEAR_MISS');
    const held = fixedAt(post.doc, bar.analysisId, post.postId, [107, 5, 10]);
    const { warnings, notes } = beamMeshOf(held, bar.analysisId);
    expect(warnings.filter((warning) => warning.startsWith('FEA_BEAM_JOINT_NEAR_MISS'))).toHaveLength(2);
    expect(warnings[0]).toContain('each structure is held by its own supports');
    expect(warnings[0]).toContain('7 mm from');
    expect(notes[2]).toContain('2 structure(s)');
  });

  it('two collinear boxes with a 1 mm gap are a near miss (warning when each is held, refusal when one floats)', () => {
    const bar = barDocument({}, 'static');
    const supported = supportsAndLoad(bar.doc, bar.analysisId, bar.barId);
    const second = addBeam(supported, bar.analysisId, [100, 10, 20], [101, 0, 0]);
    expect(refusal(second.doc, bar.analysisId)?.code).toBe('FEA_BEAM_JOINT_NEAR_MISS');
    const held = fixedAt(second.doc, bar.analysisId, second.id, [201, 5, 10]);
    const { warnings } = beamMeshOf(held, bar.analysisId);
    expect(warnings[0]).toContain('1 mm from');
    // collinear ends within the tolerance are one joint, as before
    const touching = addBeam(supported, bar.analysisId, [100, 10, 20], [100.005, 0, 0]);
    expect(beamMeshOf(touching.doc, bar.analysisId).notes[1]).toContain('1 rigid joint(s)');
  });

  it('where two ends lie inside each other the nearer-axis end moves, on a tie the shorter member: the long root bar stays straight', () => {
    const bar = barDocument({}, 'static');
    const supported = supportsAndLoad(bar.doc, bar.analysisId, bar.barId);
    const short = addBeam(supported, bar.analysisId, [10, 10, 50], [95, 1, 10]);
    const { mesh, notes } = beamMeshOf(short.doc, bar.analysisId);
    expect(notes.find((note) => note.startsWith('contact joint'))).toContain(`the start of '${short.id}'`);
    expect(mesh.nodes.find(([id]) => id === 9)).toEqual([9, 100, 5, 10]);
  });

  it('a member tilted by a contact join gets a section 1-axis exactly normal to its mesh axis in the deck', () => {
    const bar = barDocument({}, 'static');
    const supported = supportsAndLoad(bar.doc, bar.analysisId, bar.barId);
    const post = addBeam(supported, bar.analysisId, [10, 100, 10], [95, 5, 8]);
    const { mesh } = beamMeshOf(post.doc, bar.analysisId);
    const written = writeInp(post.doc, bar.analysisId, mesh);
    const text = 'text' in written ? written.text : written.message;
    const [, x, , z] = (/SECTION=RECT\n20, 10\n(\S+), (\S+), (\S+)\n/.exec(text) ?? []).map(Number);
    const first = mesh.nodes.find(([id]) => id === 1);
    const last = mesh.nodes.find(([id]) => id === 9);
    if (first === undefined || last === undefined) throw new Error('nodes');
    const axis = [last[1] - first[1], last[2] - first[2], last[3] - first[3]];
    expect(Math.abs((x as number) * (axis[0] as number) + (z as number) * (axis[2] as number))).toBeLessThan(1e-9);
    expect(Math.abs(x as number)).toBeGreaterThan(1e-3);
  });
});

describe('beam frames: laps and offset collinear gaps', () => {
  it('collinear members offset by more than the joint tolerance with an end gap are a near miss, not two silent beams', () => {
    const bar = barDocument({}, 'static');
    const supported = supportsAndLoad(bar.doc, bar.analysisId, bar.barId);
    const offset = addBeam(supported, bar.analysisId, [100, 10, 20], [101, 1, 0]);
    expect(refusal(offset.doc, bar.analysisId)?.code).toBe('FEA_BEAM_JOINT_NEAR_MISS');
    const held = fixedAt(offset.doc, bar.analysisId, offset.id, [201, 6, 10]);
    expect(beamMeshOf(held, bar.analysisId).warnings[0]).toContain('FEA_BEAM_JOINT_NEAR_MISS');
    // side-by-side parallel bars whose ends line up are not end-to-end gaps
    const beside = addBeam(supported, bar.analysisId, [100, 10, 20], [0, 4, 0]);
    expect(beamMeshOf(fixedAt(beside.doc, bar.analysisId, beside.id, [0, 9, 10]), bar.analysisId).warnings).toEqual([]);
  });

  it('refuses a lap (an end inside a collinear member: double stiffness) by name, with the remediation', () => {
    const bar = barDocument({}, 'static');
    const supported = supportsAndLoad(bar.doc, bar.analysisId, bar.barId);
    const lapped = addBeam(supported, bar.analysisId, [100, 10, 20], [50, 0, 0]);
    const refused = refusal(lapped.doc, bar.analysisId);
    expect(refused?.code).toBe('FEA_BEAM_LAP_UNSUPPORTED');
    expect(refused?.message).toContain('trim the members to meet end to end');
    expect(refused?.message).toContain('count its stiffness twice');
    // end to end within the tolerance stays a joint
    expect(refusal(addBeam(supported, bar.analysisId, [100, 10, 20], [100, 0, 0]).doc, bar.analysisId)).toBeNull();
  });
});

describe('beam deck: section 1-axis lines are pinned', () => {
  const beamLines = (text: string): string[] =>
    text
      .split('\n')
      .flatMap((line, index, all) => (line.startsWith('*BEAM SECTION') ? [line, all[index + 1] ?? '', all[index + 2] ?? ''] : []));

  it('an untilted rotated box writes the exact dimension and 1-axis lines (byte-stable)', () => {
    const bar = barDocument(null, 'modal');
    const rotated = {
      ...bar.doc,
      entities: { ...bar.doc.entities, [bar.barId]: { ...bar.doc.entities[bar.barId], rotation: [0, 0, Math.PI / 2] } },
    } as CadDocument;
    const doc = must(rotated, 'set_part_idealization', { analysisId: bar.analysisId, entityId: bar.barId, idealization: 'beam' });
    const written = writeInp(doc, bar.analysisId, beamMeshOf(doc, bar.analysisId).mesh);
    expect(beamLines('text' in written ? written.text : written.message)).toEqual([
      '*BEAM SECTION, ELSET=P_box_1_1, MATERIAL=M_1, SECTION=RECT',
      '20, 10',
      '0, 0, 1',
    ]);
  });

  it('a contact-joined frame writes the straight member as stored and the tilted one with its 1-axis made normal to the tilted axis', () => {
    const bar = barDocument({}, 'static');
    const supported = supportsAndLoad(bar.doc, bar.analysisId, bar.barId);
    const post = addBeam(supported, bar.analysisId, [10, 100, 10], [95, 5, 8]);
    const written = writeInp(post.doc, bar.analysisId, beamMeshOf(post.doc, bar.analysisId).mesh);
    expect(beamLines('text' in written ? written.text : written.message)).toEqual(PINNED_FRAME_LINES);
  });
});

describe('beam frames: result mapping on joined parts', () => {
  it('maps each node to its own section nodes on a split part (non-uniform stations) and at the joint', () => {
    const bar = barDocument({}, 'modal');
    const { doc, postId } = withPost(bar.doc, bar.analysisId, 40);
    const sized = must(doc, 'set_mesh_controls', { analysisId: bar.analysisId, globalSize: 25, order: 2 });
    const { mesh } = beamMeshOf(sized, bar.analysisId);
    const expanded: [number, number, number, number][] = [];
    const disp: Record<string, number[]> = {};
    let id = 1000;
    const section = (node: number, x: number, y: number, z: number, vertical: boolean): void => {
      const offsets: [number, number][] = [
        [-5, -5],
        [5, -5],
        [5, 5],
        [-5, 5],
      ];
      for (const [a, b] of offsets) {
        id += 1;
        expanded.push(vertical ? [id, x + a, y + b, z] : [id, x, y + a, z + 2 * b]);
        disp[String(id)] = [node, 0, 0];
      }
    };
    const own = new Set(mesh.blocks[0]?.elements.flatMap((element) => element.slice(1)));
    const upright = new Set(mesh.blocks[1]?.elements.flatMap((element) => element.slice(1)));
    for (const [node, x, y, z] of mesh.nodes) {
      if (own.has(node)) section(node, x, y, z, false);
      if (upright.has(node)) section(node, x, y, z, true);
    }
    const steps: FeResultsArtifact['steps'] = [{ step: 1, time: 1, fields: { DISP: { components: ['D1', 'D2', 'D3'], values: disp } } }];
    const mapped = mapBeamResults(sized, bar.analysisId, mesh, steps, frdNodes(expanded));
    if ('code' in mapped) throw new Error(mapped.message);
    const values = mapped.steps[0]?.fields['DISP']?.values ?? {};
    expect(Object.keys(values)).toHaveLength(mesh.nodes.length);
    for (const [node] of mesh.nodes) expect(values[String(node)]?.[0]).toBeCloseTo(node, 9);
    expect(postId).not.toBe(bar.barId);
  });
});

/** Sum of the CLOAD values on dof `dof` of a deck. */
function loadSum(text: string, dof: number): number {
  const lines = text.split('*CLOAD, OP=NEW\n')[1]?.split('\n*')[0]?.split('\n') ?? [];
  return lines.reduce((sum, line) => {
    const [, d, value] = line.split(',').map((cell) => Number(cell));
    return d === dof ? sum + (value ?? 0) : sum;
  }, 0);
}

const lineLoad = (
  doc: CadDocument,
  analysisId: string,
  entityId: string,
  extra: Record<string, unknown> = {},
): ReturnType<typeof execute> =>
  execute(doc, 'add_fea_load', {
    analysisId,
    name: 'w',
    kind: 'force',
    distribution: 'per_length',
    vector: [0, 0, -8],
    target: { entityId, pointsNear: [[0, 5, 10]] },
    ...extra,
  });

describe('add_fea_load per_length (beam line load)', () => {
  const supportedBar = (): ReturnType<typeof barDocument> => {
    const bar = barDocument({}, 'static');
    const doc = must(bar.doc, 'add_fea_constraint', {
      analysisId: bar.analysisId,
      name: 'fix',
      kind: 'fixed',
      target: { entityId: bar.barId, facesNear: [[0, 5, 10]] },
    });
    return { ...bar, doc: must(doc, 'set_mesh_controls', { analysisId: bar.analysisId, globalSize: 25, order: 2 }) };
  };

  it('writes force per length x tributary length on every node of the part (B32 L/6, 4L/6, L/6), total w L, and is pure', () => {
    const { doc, barId, analysisId } = supportedBar();
    const before = structuredClone(doc);
    const made = lineLoad(doc, analysisId, barId);
    expect(doc).toEqual(before);
    expect(made.rejected).not.toBe(true);
    expect(made.summary).toContain('per unit length along the whole beam');
    expect(caseOf(made.document, analysisId).loads[made.affected[0] ?? '']?.distribution).toBe('per_length');
    const { mesh } = beamMeshOf(made.document, analysisId);
    const written = writeInp(made.document, analysisId, mesh);
    const text = 'text' in written ? written.text : written.message;
    expect(loadSum(text, 3)).toBeCloseTo(-800, 6);
    // 4 elements of 25: end node 25 / 6 x 8, mid node 4 x 25 / 6 x 8, joint of two elements 2 x 25 / 6 x 8
    expect(text).toContain('1, 3, -33.3333');
    expect(text).toContain('2, 3, -133.333');
    expect(text).toContain('3, 3, -66.6666');
    const linear = must(made.document, 'set_mesh_controls', { analysisId, order: 1 });
    const linearText = writeInp(linear, analysisId, beamMeshOf(linear, analysisId).mesh);
    expect(loadSum('text' in linearText ? linearText.text : '', 3)).toBeCloseTo(-800, 6);
  });

  it('loads only the named part of a frame, and the T-split part with the full w L', () => {
    const bar = supportedBar();
    const { doc, postId } = withPost(bar.doc, bar.analysisId, 40);
    const post = lineLoad(doc, bar.analysisId, postId, { vector: [5, 0, 0], target: { entityId: postId, pointsNear: [[40, 5, 10]] } });
    const { mesh } = beamMeshOf(post.document, bar.analysisId);
    const text = writeInp(post.document, bar.analysisId, mesh);
    expect(loadSum('text' in text ? text.text : '', 1)).toBeCloseTo(500, 6);
    const split = lineLoad(doc, bar.analysisId, bar.barId);
    const splitMesh = beamMeshOf(split.document, bar.analysisId).mesh;
    const splitText = writeInp(split.document, bar.analysisId, splitMesh);
    expect(loadSum('text' in splitText ? splitText.text : '', 3)).toBeCloseTo(-800, 6);
  });

  it('is refused by name on a part that is not a beam, with a referencePoint, and with an unused param; update_fea_load can switch to it', () => {
    const base = barDocument(null, 'static');
    const solid = {
      ...base,
      doc: must(base.doc, 'set_part_idealization', { analysisId: base.analysisId, entityId: base.barId, idealization: 'solid' }),
    };
    const onSolid = lineLoad(solid.doc, solid.analysisId, solid.barId);
    expect(onSolid.rejected).toBe(true);
    expect(onSolid.error?.code).toBe('FEA_LOAD_INVALID');
    expect(onSolid.summary).toContain('only built for beam parts');
    expect(onSolid.document).toBe(solid.doc);
    const { doc, barId, analysisId } = supportedBar();
    const remote = lineLoad(doc, analysisId, barId, { referencePoint: [0, 0, 0] });
    expect(remote.error?.code).toBe('FEA_LOAD_INVALID');
    expect(remote.summary).toContain('no referencePoint');
    const plain = must(doc, 'add_fea_load', {
      analysisId,
      name: 'p',
      kind: 'force',
      vector: [0, 0, -8],
      target: { entityId: barId, pointsNear: [[0, 5, 10]] },
    });
    const id = Object.keys(caseOf(plain, analysisId).loads)[0] ?? '';
    const switched = execute(plain, 'update_fea_load', { analysisId, loadId: id, distribution: 'per_length' });
    expect(switched.rejected).not.toBe(true);
    expect(caseOf(switched.document, analysisId).loads[id]?.distribution).toBe('per_length');
    expect(
      execute(solid.doc, 'add_fea_load', {
        analysisId: solid.analysisId,
        name: 'g',
        kind: 'gravity',
        vector: [0, 0, -1],
        distribution: 'per_length',
      }).rejected,
    ).toBe(true);
  });
});
