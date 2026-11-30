/**
 * VC-CFD-13: the external_aero default domain is large enough. A unit-diameter sphere at Re 100 is solved on the CPU (f64) twin of the native
 * lattice-Boltzmann solver in the default domain (5 L upstream, 15 L downstream, 5 L to the sides, L = 1 m) and in the same domain with every margin
 * scaled by 1.5, at the same cells per reference length; the drag coefficient must change by less than 1 %. Hours-scale on the CPU, so it runs only
 * with LLULL_SLOW_TESTS=1 and a built llull-compute (cargo build --profile compute -p llull-compute in solver/); LLULL_DOMAIN_CELLS sets the
 * cells per diameter (default 8, the minimum the case accepts).
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { defaultContext } from '@core/commands/context';
import { execute } from '@core/commands/registry';
import { createEmptyDocument, type CadDocument } from '@core/model/types';
import type { FeaHost } from '@protocol/index';
import { cfdResultPort } from '../src/cfd/resultPort';
import { runCfdSolve } from '../src/cfd/flowSolve';
import { createFeArtifactStore, type FeArtifactCache } from '../src/fea/artifactStore';
import { createComputeRunner } from '../src/native/computeJob';
import { nativeBinaryPath } from '../src/native/nativeBinary';
import { requireTool } from '../../tests/requireTool';

const BINARY = nativeBinaryPath('llull-compute');
const SLOW = process.env['LLULL_SLOW_TESTS'] === '1';
const CELLS = Number(process.env['LLULL_DOMAIN_CELLS'] ?? 8);
if (!SLOW) console.warn('domainSensitivity: slow test, set LLULL_SLOW_TESTS=1 to run it (VC-CFD-13): skipped');
const native = it.skipIf(!SLOW || requireTool('native:llull-compute', BINARY !== null));

/** The external_aero default margins in units of L = 1 m (domainSizing.ts), around the unit sphere (|x|, |y|, |z| <= 0.5). */
const UPSTREAM = 5;
const DOWNSTREAM = 15;
const SIDE = 5;

let dir = '';
let store: FeArtifactCache;
beforeAll(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'llull-cfd-domain-'));
  store = createFeArtifactStore(dir);
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** Sphere Re 100 (rho 1, U 1, d 1, mu 0.01); `scale` 0 keeps the external_aero rule, otherwise a custom box with the default margins times `scale`. */
function model(scale: number): CadDocument {
  const added = execute({ ...createEmptyDocument(), units: 'm' }, 'add_sphere', { radius: 0.5, position: [0, 0, 0] });
  return execute(added.document, 'create_cfd_case', {
    id: 'sphere',
    entityIds: [added.affected[0] as string],
    freestream: { speedMS: 1, air: { densityKgM3: 1, temperatureK: 288.15, viscosityPaS: 0.01 } },
    reference: { areaM2: 0.7853981634, lengthM: 1 },
    cellsPerReferenceLength: CELLS,
    domain:
      scale === 0
        ? { rule: 'external_aero' }
        : {
            rule: 'custom',
            box: {
              min: [-0.5 - UPSTREAM * scale, -0.5 - SIDE * scale, -0.5 - SIDE * scale],
              max: [0.5 + DOWNSTREAM * scale, 0.5 + SIDE * scale, 0.5 + SIDE * scale],
            },
          },
  }).document;
}

async function solveCd(scale: number): Promise<{ cd: number; steps: number; converged: boolean; wallS: number }> {
  let doc = model(scale);
  const ctx = { ...defaultContext(), feaArtifacts: store, cfdResults: cfdResultPort(store) };
  const host: FeaHost = {
    getDoc: () => doc,
    applyCommand: (name, params) => {
      const result = execute(doc, name, params, ctx);
      if (result.rejected !== true) doc = result.document;
      return { summary: result.summary, affected: result.affected, isError: result.rejected === true, data: result.data };
    },
  };
  const started = Date.now();
  const result = await runCfdSolve('sphere', { device: 'cpu', maxSteps: 400_000, timeoutS: 6 * 3600 }, host, {
    store,
    runner: createComputeRunner({}, BINARY),
  });
  expect(result.isError, result.summary).toBe(false);
  const data = result.data as { steps: number; converged: boolean };
  const report = execute(doc, 'cfd_report', { caseId: 'sphere' }, ctx);
  const cd = (report.data as { forces: { cd: number } }).forces.cd;
  return { cd, steps: data.steps, converged: data.converged, wallS: (Date.now() - started) / 1000 };
}

describe('VC-CFD-13 domain sensitivity (sphere Re 100)', () => {
  native(
    'Cd changes by less than 1 % when the external_aero default domain is scaled by 1.5',
    async () => {
      const base = await solveCd(0);
      const large = await solveCd(1.5);
      const change = Math.abs(large.cd - base.cd) / base.cd;
      console.warn(
        `VC-CFD-13 (${CELLS} cells/d): Cd 1x ${base.cd.toFixed(5)} (${base.steps} steps, converged ${base.converged}, ${base.wallS.toFixed(0)} s), ` +
          `1.5x ${large.cd.toFixed(5)} (${large.steps} steps, converged ${large.converged}, ${large.wallS.toFixed(0)} s), change ${(change * 100).toFixed(3)} %`,
      );
      expect(base.converged && large.converged).toBe(true);
      expect(change).toBeLessThan(0.01);
    },
    8 * 3600_000,
  );
});
