/** Remote forces (FEA-BL, 05 FR-FEA V1 "distributed couplings for remote loads"): a force acting at `referencePoint`, carried by the target as a unit-weight RBE3. */
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import type { FeMeshArtifact } from '@core/model/analysis';
import type { Vec3 } from '@core/model/vectors';
import { remoteForceForces } from '@cae/decks/loadDistribution';
import { writeInp } from '@cae/decks/inpWriter';
import { writeBdf } from '@cae/decks/bdfWriter';
import { buildDeckContext } from '@cae/decks/context';
import { caseLoads } from '@cae/decks/mechanical';
import { analysisErrors } from '@cae/model/validate';
import { reliefAssessment } from '@cae/flightLoads/rigidBalance';
import { serializeDocument } from '@core/commands/persistence/serialization';
import { BAR_NODES, X0_NODES, X2_NODES, barDocument, barMesh, facesOn, mustRun } from './deckFixtures';
import { caseIn } from './helpers';

const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const FORCE: Vec3 = [0, 0, 100];
/** 3 length units beyond the centre (2, 0.5, 0.5) of the x = 2 end face. */
const POINT: Vec3 = [5, 0.5, 0.5];

/** The `*CLOAD` lines of a deck as node -> [fx, fy, fz]. */
function cloads(text: string): Map<number, Vec3> {
  const lines = text.split('\n');
  const start = lines.findIndex((line) => line.startsWith('*CLOAD'));
  const out = new Map<number, Vec3>();
  for (const line of lines.slice(start + 1)) {
    if (line.startsWith('*')) break;
    const [node, dof, value] = line.split(',').map((part) => Number(part.trim())) as [number, number, number];
    const entry: [number, number, number] = [...(out.get(node) ?? [0, 0, 0])] as [number, number, number];
    entry[dof - 1] = value;
    out.set(node, entry);
  }
  return out;
}

/** Resultant and moment about the origin of nodal forces on the bar nodes. */
function resultant(forces: ReadonlyMap<number, Vec3>): { force: Vec3; moment: Vec3 } {
  let force: Vec3 = [0, 0, 0];
  let moment: Vec3 = [0, 0, 0];
  for (const [id, value] of forces) {
    const node = BAR_NODES.find((candidate) => candidate[0] === id) as FeMeshArtifact['nodes'][number];
    force = [force[0] + value[0], force[1] + value[1], force[2] + value[2]];
    const arm = cross([node[1], node[2], node[3]], value);
    moment = [moment[0] + arm[0], moment[1] + arm[1], moment[2] + arm[2]];
  }
  return { force, moment };
}

const expectVec = (actual: Vec3, expected: Vec3, digits = 9): void =>
  actual.forEach((component, axis) => expect(component).toBeCloseTo(expected[axis] ?? 0, digits));

describe('remote force: add_fea_load / update_fea_load', () => {
  const { doc, analysisId, boxId } = barDocument();
  const target = { entityId: boxId, facesNear: [[2, 0.5, 0.5]] };
  const added = (): typeof doc =>
    mustRun(doc, 'add_fea_load', { analysisId, name: 'lug', kind: 'force', vector: FORCE, target, referencePoint: POINT });

  it('stores a force with its referencePoint and names the point in the summary', () => {
    const added = execute(doc, 'add_fea_load', { analysisId, name: 'lug', kind: 'force', vector: FORCE, target, referencePoint: POINT });
    expect(added.error, added.summary).toBeUndefined();
    expect(caseIn(added.document, analysisId).loads[added.affected[0] ?? '']).toMatchObject({
      kind: 'force',
      distribution: 'total',
      referencePoint: POINT,
    });
    expect(added.summary).toContain('force [0, 0, 100] acting at [5, 0.5, 0.5]');
  });

  it('refuses a remote force spread per node without changing the document', () => {
    const before = JSON.stringify(doc);
    const perNode = execute(doc, 'add_fea_load', {
      analysisId,
      name: 'lug',
      kind: 'force',
      vector: FORCE,
      target,
      referencePoint: POINT,
      distribution: 'per_node',
    });
    expect(perNode.error?.code).toBe('FEA_LOAD_INVALID');
    expect(perNode.summary).toContain('distribution "total"');
    expect(perNode.document).toBe(doc);
    expect(JSON.stringify(doc)).toBe(before);
  });

  it('update_fea_load moves a plain force to a remote point', () => {
    const added = execute(doc, 'add_fea_load', { analysisId, name: 'lug', kind: 'force', vector: FORCE, target });
    const loadId = added.affected[0] ?? '';
    const updated = execute(added.document, 'update_fea_load', { analysisId, loadId, referencePoint: POINT });
    expect(updated.error, updated.summary).toBeUndefined();
    expect(caseIn(updated.document, analysisId).loads[loadId]?.referencePoint).toEqual(POINT);
  });

  it('a remote force needs a face, an edge or three points; update_fea_load can clear the point', () => {
    const single = execute(doc, 'add_fea_load', {
      analysisId,
      name: 'lug',
      kind: 'force',
      vector: FORCE,
      referencePoint: POINT,
      target: { entityId: boxId, pointsNear: [[2, 0, 0]] },
    });
    expect(single.error?.code).toBe('FEA_LOAD_INVALID');
    expect(single.summary).toContain('remote force needs a face');
    const added = execute(doc, 'add_fea_load', { analysisId, name: 'lug', kind: 'force', vector: FORCE, target, referencePoint: POINT });
    const loadId = added.affected[0] ?? '';
    const both = execute(added.document, 'update_fea_load', { analysisId, loadId, referencePoint: POINT, clearReferencePoint: true });
    expect(both.error?.code).toBe('FEA_LOAD_INVALID');
    const cleared = execute(added.document, 'update_fea_load', { analysisId, loadId, clearReferencePoint: true });
    expect(cleared.error, cleared.summary).toBeUndefined();
    expect(caseIn(cleared.document, analysisId).loads[loadId]).not.toHaveProperty('referencePoint');
    expect(cleared.summary).not.toContain('acting at');
    const again = execute(cleared.document, 'update_fea_load', { analysisId, loadId, clearReferencePoint: true });
    expect(again.error?.code).toBe('FEA_LOAD_INVALID');
    expect(again.document).toBe(cleared.document);
  });

  it('check_analysis warns that a remote force is a fixed arm in a buckling case', () => {
    const buckling = barDocument({ analysisType: 'buckling' });
    const loaded = mustRun(buckling.doc, 'add_fea_load', {
      analysisId: buckling.analysisId,
      name: 'lug',
      kind: 'force',
      vector: FORCE,
      referencePoint: POINT,
      target: { entityId: buckling.boxId, facesNear: [[2, 0.5, 0.5]] },
    });
    const codes = (execute(loaded, 'check_analysis', { analysisId: buckling.analysisId }).data as { items: { code: string }[] }).items.map(
      (entry) => entry.code,
    );
    expect(codes).toContain('FEA_REMOTE_LOAD_FIXED_ARM');
    const plain = (execute(added(), 'check_analysis', { analysisId }).data as { items: { code: string }[] }).items.map(
      (entry) => entry.code,
    );
    expect(plain).not.toContain('FEA_REMOTE_LOAD_FIXED_ARM');
  });

  it('a saved file with a malformed referencePoint is refused at load', () => {
    const added = mustRun(doc, 'add_fea_load', { analysisId, name: 'lug', kind: 'force', vector: FORCE, target, referencePoint: POINT });
    const raw = (JSON.parse(serializeDocument(added)) as { document: Record<string, unknown> }).document;
    expect(analysisErrors(raw)).toEqual([]);
    const edited = structuredClone(raw) as { analysis: { cases: Record<string, { loads: Record<string, Record<string, unknown>> }> } };
    const load = Object.values(edited.analysis.cases[analysisId]?.loads ?? {})[0];
    if (load === undefined) throw new Error('no stored load');
    expect(load['referencePoint']).toEqual(POINT);
    load['referencePoint'] = [5, 'x', 0.5];
    expect(analysisErrors(edited).join(' ')).toContain('referencePoint must be three finite numbers');
    load['referencePoint'] = POINT;
    load['distribution'] = 'per_node';
    expect(analysisErrors(edited).join(' ')).toContain('its distribution must be total');
    load['distribution'] = 'total';
    load['kind'] = 'pressure';
    expect(analysisErrors(edited).join(' ')).toContain('takes no referencePoint');
  });
});

describe('remoteForceForces: a unit-weight RBE3', () => {
  const mesh = { nodes: BAR_NODES } as FeMeshArtifact;

  it('gives F / n per node plus the offset couple: resultant F, moment about the origin = point x F', () => {
    const carried = remoteForceForces(mesh, X2_NODES, FORCE, POINT);
    if ('refusal' in carried) throw new Error(carried.refusal);
    const { force, moment } = resultant(carried.forces);
    expectVec(force, FORCE);
    expectVec(moment, cross(POINT, FORCE));
  });

  it('with the point on the centroid it is an equal split; fewer than 3 nodes or collinear nodes are refused, whatever the offset (like an RBE3)', () => {
    const centred = remoteForceForces(mesh, X2_NODES, FORCE, [2, 0.5, 0.5]);
    if ('refusal' in centred) throw new Error(centred.refusal);
    for (const value of centred.forces.values()) expectVec(value, [0, 0, 25]);
    for (const [nodes, point] of [
      [
        [2, 4],
        [5, 0.5, 0],
      ],
      [
        [2, 4],
        [2, 0.5, 0],
      ],
      [[2], [2, 0, 0]],
      [[99], POINT],
    ] as const) {
      const refused = remoteForceForces(mesh, nodes, FORCE, point as Vec3);
      expect('refusal' in refused && refused.refusal).toContain('at least 3 target nodes that are not collinear');
    }
  });
});

describe('remote force in the decks', () => {
  const bar = barDocument();
  const doc = mustRun(bar.doc, 'add_fea_load', {
    analysisId: bar.analysisId,
    name: 'lug',
    kind: 'force',
    vector: FORCE,
    referencePoint: POINT,
    target: { entityId: bar.boxId, facesNear: [[2, 0.5, 0.5]] },
  });
  const loadId = caseIn(doc, bar.analysisId).loadOrder[0] ?? '';
  const sets = (loaded: number[] = X2_NODES): Record<string, number[]> => ({
    [`C_${bar.constraints['x0']}`]: X0_NODES,
    [`C_${bar.constraints['nodeA']}`]: [1],
    [`C_${bar.constraints['nodeB']}`]: [3],
    [`L_${loadId}`]: loaded,
  });
  const mesh = barMesh(doc, bar.analysisId, bar.boxId, sets(), { [`L_${loadId}`]: facesOn(X2_NODES) });

  it('CalculiX: *CLOAD lines on the target nodes, statically equivalent to F at the point (not area-weighted)', () => {
    const written = writeInp(doc, bar.analysisId, mesh);
    if (!('text' in written)) throw new Error(JSON.stringify(written));
    const forces = cloads(written.text);
    expect([...forces.keys()].sort()).toEqual(X2_NODES);
    const { force, moment } = resultant(forces);
    expectVec(force, FORCE);
    expectVec(moment, cross(POINT, FORCE));
  });

  it('CalculiX and the Nastran BDF refuse a target of 1 or 2 nodes, even with the point on it (an RBE3 cannot hold it)', () => {
    for (const nodes of [[2, 4], [2]]) {
      const thin = barMesh(doc, bar.analysisId, bar.boxId, sets(nodes));
      expect(writeInp(doc, bar.analysisId, thin)).toMatchObject({ code: 'FEA_LOAD_INVALID' });
      expect(writeBdf(doc, bar.analysisId, thin)).toMatchObject({ code: 'FEA_LOAD_INVALID' });
    }
  });

  it('scales the point to the analysis length unit (document in cm, analysis in mm) and the load by the step factor', () => {
    const inCm = mustRun(doc, 'set_units', { units: 'cm' });
    const written = writeInp(inCm, bar.analysisId, barMesh(inCm, bar.analysisId, bar.boxId, sets()));
    if (!('text' in written)) throw new Error(JSON.stringify(written));
    const { force, moment } = resultant(cloads(written.text));
    expectVec(force, FORCE);
    expectVec(moment, cross([50, 5, 5], FORCE));
    const ctx = buildDeckContext(doc, bar.analysisId, mesh);
    if (ctx === null) throw new Error('no deck context');
    const acc = caseLoads(ctx, 'LC1', { scale: () => 2, parameters: '', boundary: false });
    if ('code' in acc) throw new Error(acc.message);
    const doubled = new Map<number, Vec3>();
    for (const [node, dof, value] of acc.forces.values()) {
      const entry: [number, number, number] = [...(doubled.get(node) ?? [0, 0, 0])] as [number, number, number];
      entry[dof - 1] = value;
      doubled.set(node, entry);
    }
    expectVec(resultant(doubled).force, [0, 0, 200]);
    expectVec(resultant(doubled).moment, cross(POINT, [0, 0, 200]));
  });

  it('Nastran BDF: a FORCE on a reference GRID at the point, held by an RBE3 over the target nodes; no FORCE on the target nodes', () => {
    const written = writeBdf(doc, bar.analysisId, mesh);
    if (!('text' in written)) throw new Error(JSON.stringify(written));
    const lines = written.text.split('\n');
    const grid = lines.find((line) => line.startsWith('GRID') && /\s5\.\s+\.5\s+\.5/.test(line));
    expect(grid, written.text).toBeDefined();
    const gridId = (grid ?? '').slice(8, 16).trim();
    expect(lines.some((line) => line.startsWith('RBE3') && line.slice(24, 32).trim() === gridId)).toBe(true);
    const forceCards = lines.filter((line) => line.startsWith('FORCE'));
    expect(forceCards).toHaveLength(1);
    expect((forceCards[0] ?? '').slice(16, 24).trim()).toBe(gridId);
    expect(written.text).toContain(`remote force '${loadId}' on reference grid ${gridId}`);
  });
});

describe('remote force in the free-body balance (14 FLL relief check)', () => {
  it('a remote force acts at its referencePoint: +F and -F at the same point balance, whatever faces carry them', () => {
    const bar = barDocument();
    let doc = bar.doc;
    for (const [sign, face] of [
      [1, [2, 0.5, 0.5]],
      [-1, [0, 0.5, 0.5]],
    ] as const)
      doc = mustRun(doc, 'add_fea_load', {
        analysisId: bar.analysisId,
        name: `remote ${sign}`,
        kind: 'force',
        vector: [0, 0, 10 * sign],
        referencePoint: [5, 0.5, 0.5],
        target: { entityId: bar.boxId, facesNear: [face] },
      });
    const analysis = caseIn(doc, bar.analysisId);
    const x0 = bar.constraints['x0'] ?? '';
    const freeBody = {
      ...analysis,
      constraints: { ...analysis.constraints, [x0]: { ...analysis.constraints[x0], freeBody: true as const } },
    };
    const balance = reliefAssessment(doc, freeBody as typeof analysis)?.balances[0];
    expect(balance?.appliedForce).toBeGreaterThan(0);
    expect(balance?.residualMoment).toBeCloseTo(0, 9);
    expect(balance?.balanced).toBe(true);
  });
});
