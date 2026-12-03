/**
 * FEA-BL remote force through the real CalculiX 2.21 (no mesher): a 100 x 10 x 10 mm steel cantilever (hand-built structured C3D10 mesh, Freudenthal split of
 * 20 x 2 x 2 hexes) clamped at x = 0 carries F = (0, 0, -100) N acting at P = (150, 5, 5), 50 mm beyond the tip face, through the deck writer's unit-weight
 * RBE3 nodal forces. Checks: (1) the solved reactions balance F at P exactly (sum RF = -F, sum x x RF = -P x F), which proves the deck carries the force at P and
 * not at the face; (2) the tip deflection is the Timoshenko cantilever with a rigid extension, F L^3 / (3 EI) + F a L^2 / (2 EI) + F L / (k G A), and the
 * offset term alone (P at the face centre vs 50 mm beyond) is F a L^2 / (2 EI). Skipped without ccx.
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { defaultContext } from '@core/commands/context';
import { execute } from '@core/commands/registry';
import type { FeMeshArtifact } from '@core/model/analysis';
import type { Vec3 } from '@core/model/vectors';
import { createEmptyDocument, type CadDocument } from '@core/model/types';
import { writeInp } from '@cae/decks/inpWriter';
import { analysisInputHash } from '@cae/hash/inputHash';
import { parseFrd } from '@cae/results/frdReader';
import { createCcxRunner } from '../src/fea/ccxProcess';
import { requireTools } from '../../tests/requireTool';
import { FEA_TOOL_ENV, HAS_CCX } from './feaTestSupport';

const LENGTH = 100;
const SIDE = 10;
const E = 200_000;
const NU = 0.3;
const FORCE: Vec3 = [0, 0, -100];
const CELLS: Vec3 = [20, 2, 2];
const source = { citation: 'test input (cantilever benchmark), not a material claim' };

const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

/** Structured C3D10 mesh of [0, LENGTH] x [0, SIDE] x [0, SIDE]: each hex cut into the 6 Freudenthal tetrahedra (conforming), mid-edge nodes shared. */
function beamMesh(): { nodes: FeMeshArtifact['nodes']; elements: number[][]; at: (x: number) => number[] } {
  const nodes: [number, number, number, number][] = [];
  const ids = new Map<string, number>();
  const step: Vec3 = [LENGTH / CELLS[0], SIDE / CELLS[1], SIDE / CELLS[2]];
  // node keys on the half-step lattice (2i, 2j, 2k) so mid-edge nodes are exact
  const node = (i: number, j: number, k: number): number => {
    const key = `${i},${j},${k}`;
    let id = ids.get(key);
    if (id === undefined) {
      id = nodes.length + 1;
      ids.set(key, id);
      nodes.push([id, (i * step[0]) / 2, (j * step[1]) / 2, (k * step[2]) / 2]);
    }
    return id;
  };
  const axes: Vec3[] = [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ];
  const orders = [
    [0, 1, 2],
    [0, 2, 1],
    [1, 0, 2],
    [1, 2, 0],
    [2, 0, 1],
    [2, 1, 0],
  ];
  const elements: number[][] = [];
  for (let i = 0; i < CELLS[0]; i++)
    for (let j = 0; j < CELLS[1]; j++)
      for (let k = 0; k < CELLS[2]; k++)
        for (const order of orders) {
          const corners: Vec3[] = [[2 * i, 2 * j, 2 * k]];
          for (const axis of order) {
            const last = corners[corners.length - 1] as Vec3;
            const e = axes[axis] as Vec3;
            corners.push([last[0] + 2 * e[0], last[1] + 2 * e[1], last[2] + 2 * e[2]]);
          }
          const [a, b, c, d] = corners as [Vec3, Vec3, Vec3, Vec3];
          const volume = (() => {
            const u: Vec3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
            const v: Vec3 = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
            const w: Vec3 = [d[0] - a[0], d[1] - a[1], d[2] - a[2]];
            const n = cross(u, v);
            return n[0] * w[0] + n[1] * w[1] + n[2] * w[2];
          })();
          const [p1, p2, p3, p4] = volume > 0 ? [a, b, c, d] : [a, c, b, d];
          const mid = (p: Vec3, q: Vec3): number => node((p[0] + q[0]) / 2, (p[1] + q[1]) / 2, (p[2] + q[2]) / 2);
          const id = (p: Vec3): number => node(p[0], p[1], p[2]);
          elements.push([
            elements.length + 1,
            id(p1),
            id(p2),
            id(p3),
            id(p4),
            mid(p1, p2),
            mid(p2, p3),
            mid(p3, p1),
            mid(p1, p4),
            mid(p2, p4),
            mid(p3, p4),
          ]);
        }
  const at = (x: number): number[] => nodes.filter((entry) => Math.abs(entry[1] - x) < 1e-9).map((entry) => entry[0]);
  return { nodes, elements, at };
}

let directory = '';
beforeAll(() => {
  directory = mkdtempSync(path.join(tmpdir(), 'llull-remote-force-'));
});
afterAll(() => rmSync(directory, { recursive: true, force: true }));

interface Solved {
  readonly tipUz: number;
  readonly reactions: ReadonlyMap<number, Vec3>;
  readonly nodes: FeMeshArtifact['nodes'];
}

/** Builds the cantilever with the remote force at `point`, writes the deck, adds a per-node RF print of the clamp and runs ccx. */
async function solve(point: Vec3): Promise<Solved> {
  let doc: CadDocument = createEmptyDocument();
  const step = (name: string, params: Record<string, unknown>): string => {
    const result = execute(doc, name, params, defaultContext());
    expect(result.rejected, result.summary).not.toBe(true);
    doc = result.document;
    return result.affected[0] ?? '';
  };
  step('set_units', { units: 'mm' });
  const boxId = step('add_box', { size: [LENGTH, SIDE, SIDE], position: [0, 0, 0], anchor: 'min' });
  step('create_material', { name: 'steel', density: 0.0078, color: '#9aa0a6', metalness: 1, roughness: 0.4 });
  step('add_material_model', {
    material: 'steel',
    id: 'elastic',
    model: { kind: 'elastic_isotropic', E: { value: E, unit: 'MPa' }, nu: { value: NU, unit: '1' } },
    basis: 'company',
    source,
  });
  step('define_constitutive_set', { material: 'steel', set: { id: 'set', elastic: 'elastic' }, makeDefault: true });
  step('assign_material', { materialName: 'steel', entityIds: [boxId] });
  const analysisId = step('create_analysis', { name: 'remote', analysisType: 'static', unitSystem: 'N-mm-t-s', solver: 'calculix' });
  step('set_part_idealization', { analysisId, entityId: boxId, idealization: 'solid' });
  const clamp = step('add_fea_constraint', {
    analysisId,
    name: 'clamp',
    kind: 'fixed',
    target: { entityId: boxId, facesNear: [[0, 5, 5]] },
  });
  const load = step('add_fea_load', {
    analysisId,
    name: 'lug',
    kind: 'force',
    vector: FORCE,
    referencePoint: point,
    target: { entityId: boxId, facesNear: [[LENGTH, 5, 5]] },
  });
  const beam = beamMesh();
  const mesh: FeMeshArtifact = {
    kind: 'fe_mesh',
    unitSystem: 'N-mm-t-s',
    mesher: 'test',
    mesherVersion: '1',
    inputHash: analysisInputHash(doc, analysisId, 'mesh'),
    nodes: beam.nodes,
    blocks: [{ type: 'C3D10', entityId: boxId, elements: beam.elements }],
    nodeSets: { [`C_${clamp}`]: beam.at(0), [`L_${load}`]: beam.at(LENGTH) },
    faceSets: {},
    targets: {},
  };
  const deck = writeInp(doc, analysisId, mesh);
  if (!('text' in deck)) throw new Error(JSON.stringify(deck));
  const clampSet = /\*NSET, *NSET=([^\s,]*C_[^\s,]*)/.exec(deck.text)?.[1];
  expect(clampSet, deck.text.slice(0, 400)).toBeDefined();
  const text = deck.text.replace(/\*END STEP/, `*NODE PRINT, NSET=${clampSet}\nRF\n*END STEP`);
  const job = mkdtempSync(path.join(directory, 'job-'));
  writeFileSync(path.join(job, 'job.inp'), text);
  const ran = await createCcxRunner({ ...FEA_TOOL_ENV }).run(job, 'job', 120_000);
  expect(ran.exitCode, ran.log).toBe(0);
  const displacement = parseFrd(readFileSync(path.join(job, 'job.frd'), 'utf8'))[0]?.fields['DISP']?.values ?? {};
  const tip = beam.at(LENGTH);
  const tipUz = tip.reduce((sum, id) => sum + (displacement[String(id)]?.[2] ?? 0), 0) / tip.length;
  const reactions = new Map<number, Vec3>();
  const dat = readFileSync(path.join(job, 'job.dat'), 'utf8');
  for (const line of dat.slice(dat.indexOf('forces (fx,fy,fz)')).split('\n').slice(1)) {
    const fields = line.trim().split(/\s+/).map(Number);
    if (fields.length !== 4 || fields.some((value) => !Number.isFinite(value))) continue;
    reactions.set(fields[0] ?? 0, [fields[1] ?? 0, fields[2] ?? 0, fields[3] ?? 0]);
  }
  return { tipUz, reactions, nodes: beam.nodes };
}

describe.skipIf(requireTools([['calculix', HAS_CCX]]))('remote force on a real CalculiX solve (cantilever, C3D10)', () => {
  it('the reactions balance F acting at the reference point, and the tip deflection follows beam theory with the offset term', async () => {
    const offset = 50;
    const remote = await solve([LENGTH + offset, SIDE / 2, SIDE / 2]);
    const atFace = await solve([LENGTH, SIDE / 2, SIDE / 2]);
    const position = new Map(remote.nodes.map((entry) => [entry[0], [entry[1], entry[2], entry[3]] as Vec3]));
    let reaction: Vec3 = [0, 0, 0];
    let moment: Vec3 = [0, 0, 0];
    expect(remote.reactions.size).toBeGreaterThan(10);
    for (const [id, rf] of remote.reactions) {
      reaction = [reaction[0] + rf[0], reaction[1] + rf[1], reaction[2] + rf[2]];
      const arm = cross(position.get(id) ?? [0, 0, 0], rf);
      moment = [moment[0] + arm[0], moment[1] + arm[1], moment[2] + arm[2]];
    }
    const applied = cross([LENGTH + offset, SIDE / 2, SIDE / 2], FORCE);
    reaction.forEach((component, axis) => expect(component + (FORCE[axis] ?? 0)).toBeCloseTo(0, 3));
    moment.forEach((component, axis) => expect((component + (applied[axis] ?? 0)) / 15_000).toBeCloseTo(0, 5));
    const inertia = (SIDE * SIDE ** 3) / 12;
    const shear = (FORCE[2] * LENGTH) / ((10 / 12) * (E / (2 * (1 + NU))) * SIDE * SIDE);
    const bending = (FORCE[2] * LENGTH ** 3) / (3 * E * inertia);
    const offsetTerm = (FORCE[2] * offset * LENGTH ** 2) / (2 * E * inertia);
    console.warn(
      `remote force cantilever: tip uz ${remote.tipUz.toFixed(5)} vs ${(bending + offsetTerm + shear).toFixed(5)} mm; offset term ${(remote.tipUz - atFace.tipUz).toFixed(5)} vs ${offsetTerm.toFixed(5)} mm`,
    );
    expect(Math.abs(atFace.tipUz / (bending + shear) - 1)).toBeLessThan(0.02);
    expect(Math.abs(remote.tipUz / (bending + offsetTerm + shear) - 1)).toBeLessThan(0.02);
    expect(Math.abs((remote.tipUz - atFace.tipUz) / offsetTerm - 1)).toBeLessThan(0.02);
  }, 240_000);
});
