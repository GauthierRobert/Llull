/** Gap 12 S3P-M4, VC-S3P-03 / 04 and VC-HVC-10: equal-friction / velocity / transport sizing to the spec list, and the path pressure drop of a 12 m main. */

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { STANDARD_AIR } from '@aec/systems/hvac/flow/air';
import { equivalentDiameter } from '@aec/systems/hvac/flow/section';
import { getHvac, type HvacSpec } from '@aec/systems/hvac/model';
import { equalFrictionDiameter, sizeRun } from '@aec/systems/hvac/network/sizing';
import { apply, data, expectRefusal, ok } from '../../../helpers/commandAssertions';
import { expectPure } from '../../../helpers/expectNoOp';
import { GALV_SPEC, ahuDoc, mainDoc, onlyRun } from './fixtures';

const S3P = JSON.parse(
  readFileSync(path.resolve(__dirname, '../../../../docs/plant/12-smart3d-parity/validation/data/expected_closed_forms.json'), 'utf8'),
) as { hvac: Record<string, Record<string, number>> };
const HVC = JSON.parse(
  readFileSync(path.resolve(__dirname, '../../../../docs/systems/01-hvac/validation/data/expected_closed_forms.json'), 'utf8'),
) as Record<string, Record<string, number>>;

const spec = (doc = ahuDoc()): HvacSpec => getHvac(doc).specs['GALV-LP'] as HvacSpec;

describe('sizing functions (VC-S3P-03, VC-HVC-10)', () => {
  const vc = S3P.hvac['VC-S3P-03'] as Record<string, number>;
  it('equal friction 1.0 m3/s at 1.0 Pa/m: exact 441.51, rounds up to 450 with gradient 0.9103', () => {
    expect(Math.abs(equalFrictionDiameter(1, 1, STANDARD_AIR, 0.09) - (vc['exactDiameterMm'] as number))).toBeLessThan(0.01);
    const result = sizeRun('equal_friction', 'round', 1, { targetPaPerM: 1 }, STANDARD_AIR, spec());
    expect(result).toMatchObject({ ok: true, section: { shape: 'round', diameterMm: vc['selectedDiameterMm'] } });
  });

  it('velocity rounds up; transport velocity rounds down (0.5 m3/s at >= 18 m/s -> 160)', () => {
    const velocity = sizeRun('velocity', 'round', 1, { maxVelocityMs: 6 }, STANDARD_AIR, spec());
    expect(velocity).toMatchObject({ ok: true, section: { diameterMm: 500 } });
    const vc10 = HVC['VC-HVC-10'] as Record<string, number>;
    const transport = sizeRun(
      'transport_velocity',
      'round',
      vc10['flowM3s'] as number,
      { minVelocityMs: vc10['transportMinMs'] },
      STANDARD_AIR,
      spec(),
    );
    expect(transport).toMatchObject({ ok: true, section: { diameterMm: vc10['selectedMm'] } });
    expect(Math.abs((transport as { exactDiameterMm: number }).exactDiameterMm - (vc10['maxDiameterMm'] as number))).toBeLessThan(0.01);
  });

  it('rectangular: smallest spec section whose De covers the round size within the aspect limit', () => {
    const result = sizeRun('equal_friction', 'rect', 1, { targetPaPerM: 1 }, STANDARD_AIR, spec());
    expect(result).toMatchObject({ ok: true });
    const section = (result as { section: { widthMm: number; depthMm: number } }).section;
    expect(equivalentDiameter({ shape: 'rect', ...section })).toBeGreaterThanOrEqual(441.5);
    expect(Math.max(section.widthMm, section.depthMm) / Math.min(section.widthMm, section.depthMm)).toBeLessThanOrEqual(4);
    expect(sizeRun('velocity', 'flat_oval', 0.5, { maxVelocityMs: 8 }, STANDARD_AIR, spec())).toMatchObject({
      ok: true,
      section: { majorMm: 600, minorMm: 250 },
    });
  });

  it('reports a missing target and a flow no spec size carries', () => {
    expect(sizeRun('equal_friction', 'round', 1, {}, STANDARD_AIR, spec())).toBe('equal_friction needs targetPaPerM > 0');
    expect(sizeRun('velocity', 'round', 1, {}, STANDARD_AIR, spec())).toBe('velocity needs maxVelocityMs > 0');
    expect(sizeRun('velocity', 'round', 50, { maxVelocityMs: 5 }, STANDARD_AIR, spec())).toMatchObject({ ok: false });
    expect(sizeRun('transport_velocity', 'round', 0.01, { minVelocityMs: 25 }, STANDARD_AIR, spec())).toMatchObject({ ok: false });
  });
});

describe('size_ducts', () => {
  const terminalDoc = (): ReturnType<typeof mainDoc> => {
    const doc = mainDoc();
    return apply(doc, 'add_air_terminal', { runId: onlyRun(doc).id, port: 'end', type: 'diffuser', designFlowM3s: 1, pressureDropPa: 0 });
  };

  it('sizes the main from the summed terminal flows and re-derives its bodies', () => {
    const doc = terminalDoc();
    const result = ok(doc, 'size_ducts', { systemId: 'SA-1', method: 'equal_friction', targetPaPerM: 1 });
    const rows = (result.data as { runs: Array<Record<string, number>> }).runs;
    expect(rows[0]).toMatchObject({ flowM3s: 1, diameterMm: 450 });
    expect(rows[0]?.['exactDiameterMm']).toBeCloseTo(441.51, 1);
    expect(onlyRun(result.document).section).toEqual({ shape: 'round', diameterMm: 450 });
    expect(getHvac(result.document).sizing['SA-1']).toEqual({ method: 'equal_friction', targetPaPerM: 1 });
    expect(result.affected).toContain(onlyRun(doc).id);
    expect(result.summary).toContain('Ø450');
  });

  it('refuses an unknown system, no flow, a missing target and a size off the spec', () => {
    expectRefusal(ahuDoc(), 'size_ducts', { systemId: 'X', method: 'velocity', maxVelocityMs: 5 }, 'HVC_SYSTEM_UNKNOWN');
    expectRefusal(mainDoc(), 'size_ducts', { systemId: 'SA-1', method: 'velocity', maxVelocityMs: 5 }, 'HVC_NO_FLOW');
    expectRefusal(terminalDoc(), 'size_ducts', { systemId: 'SA-1', method: 'equal_friction' }, 'HVC_SIZING_INVALID');
    expectRefusal(terminalDoc(), 'size_ducts', { systemId: 'SA-1', method: 'velocity', maxVelocityMs: 0.5 }, 'HVC_SIZE_NOT_IN_SPEC');
  });

  it('refuses a size whose elbows no longer fit a short leg', () => {
    let doc = apply(ahuDoc(), 'route_duct', {
      systemId: 'SA-1',
      specId: 'GALV-LP',
      shape: 'round',
      size: 'auto',
      from: { point: [0, 0, 3000] },
      legs: [
        { direction: '+X', length: 300 },
        { direction: '+Y', length: 3000 },
      ],
    });
    doc = apply(doc, 'add_air_terminal', { runId: onlyRun(doc).id, port: 'end', type: 'grille', designFlowM3s: 1 });
    expectRefusal(doc, 'size_ducts', { systemId: 'SA-1', method: 'equal_friction', targetPaPerM: 1 }, 'HVC_ROUTE_INVALID');
  });

  it('is pure', () => {
    const doc = terminalDoc();
    expectPure(doc, () => execute(doc, 'size_ducts', { systemId: 'SA-1', method: 'equal_friction', targetPaPerM: 1 }));
  });
});

describe('hvac_pressure_drop (VC-S3P-04)', () => {
  const vc = S3P.hvac['VC-S3P-04'] as Record<string, number>;
  it('12 m of round 400 at 1.0 m3/s with two C = 0.22 elbows: 36.3433 Pa', () => {
    let doc = mainDoc({ diameterMm: 400 });
    doc = apply(doc, 'add_air_terminal', { runId: onlyRun(doc).id, port: 'end', type: 'diffuser', designFlowM3s: 1, pressureDropPa: 0 });
    const result = data<{ paths: Array<Record<string, number | boolean>>; criticalPath: { totalPa: number; terminal: string } }>(
      doc,
      'hvac_pressure_drop',
      { systemId: 'SA-1' },
    );
    const [only] = result.paths;
    expect(Math.abs((only?.['straightPa'] as number) - (vc['straightLossPa'] as number))).toBeLessThan(1e-3);
    expect(Math.abs((only?.['fittingPa'] as number) - 2 * (vc['elbowPressureLossPa'] as number))).toBeLessThan(1e-3);
    expect(Math.abs(result.criticalPath.totalPa - (vc['runTotalPa'] as number))).toBeLessThan(1e-3);
    expect(only?.['complete']).toBe(true);
    expect(only?.['balancingPa']).toBe(0);
  });

  it('a branch run adds the spec tee loss; a component its rated drop scaled by (Q / Qr)^2; an in-line transition its coefficient', () => {
    let doc = mainDoc({ diameterMm: 400 });
    const main = onlyRun(doc).id;
    doc = apply(doc, 'route_duct', {
      systemId: 'SA-1',
      specId: 'GALV-LP',
      shape: 'round',
      size: { diameterMm: 250 },
      from: { run: main, atMm: 2000 },
      legs: [{ direction: '-Y', length: 3000 }],
    });
    const branch = getHvac(doc).runOrder[1] as string;
    doc = apply(doc, 'add_air_terminal', { runId: branch, port: 'end', type: 'grille', designFlowM3s: 0.2, pressureDropPa: 10 });
    doc = apply(doc, 'insert_duct_component', {
      runId: branch,
      at: { leg: 0, distance: 1500 },
      type: 'vav',
      ratedPressureDropPa: 40,
      ratedFlowM3s: 0.4,
      lossSource: 'maker',
    });
    doc = apply(doc, 'route_duct', {
      systemId: 'SA-1',
      specId: 'GALV-LP',
      shape: 'round',
      size: { diameterMm: 300 },
      from: { run: main, atMm: 12000 },
      legs: [{ direction: '+Z', length: 1000 }],
    });
    const tail = getHvac(doc).runOrder[2] as string;
    doc = apply(doc, 'add_air_terminal', { runId: tail, port: 'end', type: 'diffuser', designFlowM3s: 0.6, pressureDropPa: 20 });
    const result = data<{
      paths: Array<{ terminalId: string; componentPa: number; fittingPa: number; terminalPa: number; complete: boolean; runIds: string[] }>;
    }>(doc, 'hvac_pressure_drop', { systemId: 'SA-1' });
    const [toTail, toBranch] = [result.paths[1], result.paths[0]];
    expect(toBranch?.componentPa).toBeCloseTo(40 * 0.25, 9);
    expect(toBranch?.terminalPa).toBe(10);
    expect(toBranch?.runIds).toEqual([main, branch]);
    expect(toTail?.complete).toBe(true);
    expect(toTail?.fittingPa).toBeGreaterThan(0);
    const unsized = apply(mainDoc(), 'add_air_terminal', { runId: onlyRun(mainDoc()).id, port: 'end', type: 'diffuser', designFlowM3s: 1 });
    expect(data<{ indexPa: unknown; unsizedRuns: string[] }>(unsized, 'hvac_pressure_drop', { systemId: 'SA-1' })).toMatchObject({
      indexPa: null,
    });
    expectRefusal(doc, 'hvac_pressure_drop', { systemId: 'NOPE' }, 'HVC_SYSTEM_UNKNOWN');
    expect(GALV_SPEC.fittings).toHaveLength(4);
  });
});
