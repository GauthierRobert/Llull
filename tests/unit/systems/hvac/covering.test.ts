/** HVAC follow-up: duct insulation and lining on runs (spec rows, set_duct_covering, free section in flow / sizing / drop, takeoff, clash envelope, IFC, load validation). */

import { describe, expect, it } from 'vitest';
import { deserializeDocument, serializeDocument } from '@core/commands/persistence/serialization';
import { execute } from '@core/commands/registry';
import type { CadDocument } from '@core/model/types';
import { externalBodies } from '@aec/industrial/clash/clashSources';
import { STANDARD_AIR } from '@aec/systems/hvac/flow/air';
import { flowWall, freeSection, outerSize } from '@aec/systems/hvac/flow/covering';
import { ductFlow } from '@aec/systems/hvac/flow/ductFlow';
import { getHvac, type HvacSpec } from '@aec/systems/hvac/model';
import { equalFrictionDiameter } from '@aec/systems/hvac/network/sizing';
import { hvacErrors } from '@aec/systems/hvac/validate';
import { apply, data, expectRefusal, ok } from '../../../helpers/commandAssertions';
import { expectPure } from '../../../helpers/expectNoOp';
import { GALV_SPEC, ahuDoc, mainDoc, onlyRun } from './fixtures';

const COVERINGS = [
  { id: 'LINER-25', kind: 'lining', material: 'acoustic liner', thicknessMm: 25, roughnessMm: 1.5, source: 'maker data sheet (test)' },
  { id: 'LINER-SMOOTH', kind: 'lining', material: 'coated liner', thicknessMm: 10 },
  { id: 'WOOL-50', kind: 'insulation', material: 'mineral wool', thicknessMm: 50, source: 'project spec (test)' },
];

const coveredDoc = (): CadDocument => apply(ahuDoc(), 'import_hvac_spec', { spec: { ...GALV_SPEC, coverings: COVERINGS }, replace: true });

const terminalDoc = (doc: CadDocument, flow = 1): CadDocument =>
  apply(doc, 'add_air_terminal', { runId: onlyRun(doc).id, port: 'end', type: 'diffuser', designFlowM3s: flow, pressureDropPa: 0 });

describe('covering rows in the spec', () => {
  it('stores insulation and lining rows with thickness, material, lining roughness and source', () => {
    const spec = getHvac(coveredDoc()).specs['GALV-LP'] as HvacSpec;
    expect(spec.coverings).toEqual(COVERINGS);
    expect(execute(ahuDoc(), 'create_hvac_spec', { ...GALV_SPEC, id: 'C2', coverings: COVERINGS }).summary).toContain('3 covering row(s)');
  });

  it('refuses malformed rows: duplicate id, no thickness, roughness on insulation, unknown field', () => {
    const base = ahuDoc();
    const bad = (coverings: unknown[]): string =>
      expectRefusal(base, 'import_hvac_spec', { spec: { ...GALV_SPEC, id: 'X', coverings }, replace: true }, 'HVC_SPEC_INVALID').summary;
    expect(bad([COVERINGS[0], COVERINGS[0]])).toContain('unique');
    expect(bad([{ id: 'A', kind: 'lining', material: 'm' }])).toContain('thicknessMm');
    expect(bad([{ id: 'A', kind: 'insulation', material: 'm', thicknessMm: 20, roughnessMm: 1 }])).toContain('lining row');
    expect(bad([{ id: 'A', kind: 'insulation', material: 'm', thicknessMm: 20, colour: 'red' }])).toContain('colour');
  });
});

describe('free section and outer size', () => {
  it('shrinks every shape by the lining on each side and refuses a lining that fills the duct', () => {
    expect(freeSection({ shape: 'round', diameterMm: 400 }, 25)).toEqual({ shape: 'round', diameterMm: 350 });
    expect(freeSection({ shape: 'rect', widthMm: 600, depthMm: 300 }, 25)).toEqual({ shape: 'rect', widthMm: 550, depthMm: 250 });
    expect(freeSection({ shape: 'flat_oval', majorMm: 600, minorMm: 250 }, 25)).toEqual({ shape: 'flat_oval', majorMm: 550, minorMm: 200 });
    expect(freeSection({ shape: 'round', diameterMm: 50 }, 25)).toBeNull();
    expect(freeSection({ shape: 'rect', widthMm: 600, depthMm: 50 }, 25)).toBeNull();
    expect(freeSection({ shape: 'flat_oval', majorMm: 600, minorMm: 50 }, 25)).toBeNull();
    const round = { shape: 'round', diameterMm: 400 } as const;
    expect(freeSection(round, 0)).toBe(round);
    expect(outerSize(round, 50)).toEqual([500, 500]);
    expect(outerSize({ shape: 'rect', widthMm: 600, depthMm: 300 }, 50)).toEqual([700, 400]);
  });

  it('flowWall: the lining roughness replaces the spec roughness only when the row has one', () => {
    const spec = getHvac(coveredDoc()).specs['GALV-LP'] as HvacSpec;
    const section = { shape: 'round', diameterMm: 400 } as const;
    expect(flowWall({ liningId: 'LINER-25' }, spec, section)).toEqual({ section: { shape: 'round', diameterMm: 350 }, roughnessMm: 1.5 });
    expect(flowWall({ liningId: 'LINER-SMOOTH' }, spec, section)).toEqual({
      section: { shape: 'round', diameterMm: 380 },
      roughnessMm: 0.09,
    });
    expect(flowWall({ insulationId: 'WOOL-50' }, spec, section)).toEqual({ section, roughnessMm: 0.09 });
    expect(flowWall({ liningId: 'NOPE' }, spec, section)).toEqual({ section, roughnessMm: 0.09 });
  });
});

describe('set_duct_covering and route_duct', () => {
  it('puts a lining and an insulation on a run, re-derives its bodies and reports the ids', () => {
    const doc = mainDoc({ diameterMm: 400 }, coveredDoc());
    const run = onlyRun(doc);
    const result = ok(doc, 'set_duct_covering', { runIds: [run.id], liningId: 'LINER-25', insulationId: 'WOOL-50' });
    const next = onlyRun(result.document);
    expect(next).toMatchObject({ liningId: 'LINER-25', insulationId: 'WOOL-50', section: { shape: 'round', diameterMm: 400 } });
    expect(next.entityIds).toEqual(run.entityIds);
    expect(result.affected).toContain(run.id);
    expect(result.summary).toContain('size_ducts');
    expect(result.document.order).toEqual(doc.order);
  });

  it('targets every run of a system, clears a kind, and no-ops when nothing changes', () => {
    const doc = mainDoc({ diameterMm: 400 }, coveredDoc());
    const lined = apply(doc, 'set_duct_covering', { systemId: 'SA-1', liningId: 'LINER-25', insulationId: 'WOOL-50' });
    const cleared = apply(lined, 'set_duct_covering', { systemId: 'SA-1', clear: ['lining'] });
    expect(onlyRun(cleared).liningId).toBeUndefined();
    expect(onlyRun(cleared).insulationId).toBe('WOOL-50');
    const same = execute(lined, 'set_duct_covering', { systemId: 'SA-1', liningId: 'LINER-25' });
    expect(same.document).toBe(lined);
    expect(same.summary).toContain('already');
  });

  it('refuses a missing row, a wrong kind, a lining that fills the duct, unknown targets and empty requests', () => {
    const doc = mainDoc({ diameterMm: 400 }, coveredDoc());
    const id = onlyRun(doc).id;
    expectRefusal(doc, 'set_duct_covering', { runIds: [id], liningId: 'NOPE' }, 'HVC_COVERING_INVALID');
    expectRefusal(doc, 'set_duct_covering', { runIds: [id], liningId: 'WOOL-50' }, 'HVC_COVERING_INVALID');
    expectRefusal(doc, 'set_duct_covering', { runIds: [id], insulationId: 'LINER-25' }, 'HVC_COVERING_INVALID');
    expectRefusal(doc, 'set_duct_covering', { runIds: [id] }, 'HVC_COVERING_INVALID');
    expectRefusal(doc, 'set_duct_covering', { runIds: [id], liningId: 'LINER-25', clear: ['lining'] }, 'HVC_COVERING_INVALID');
    expectRefusal(doc, 'set_duct_covering', { runIds: ['nope'], liningId: 'LINER-25' }, 'HVC_RUN_UNKNOWN');
    expectRefusal(doc, 'set_duct_covering', { liningId: 'LINER-25' }, 'HVC_RUN_UNKNOWN');
    expectRefusal(doc, 'set_duct_covering', { systemId: 'NOPE', liningId: 'LINER-25' }, 'HVC_SYSTEM_UNKNOWN');
    expectRefusal(doc, 'set_duct_covering', { systemId: 'NO-RUNS-HERE', liningId: 'LINER-25' }, 'HVC_SYSTEM_UNKNOWN');
    const thin = apply(coveredDoc(), 'import_hvac_spec', {
      spec: { ...GALV_SPEC, roundSizesMm: [40, ...GALV_SPEC.roundSizesMm], coverings: COVERINGS },
      replace: true,
    });
    const small = mainDoc({ diameterMm: 40 }, thin);
    expectRefusal(small, 'set_duct_covering', { systemId: 'SA-1', liningId: 'LINER-25' }, 'HVC_COVERING_INVALID');
  });

  it('refuses a run whose spec was replaced without its row; the run is marked broken by a too thick lining', () => {
    const doc = apply(mainDoc({ diameterMm: 100 }, coveredDoc()), 'set_duct_covering', { systemId: 'SA-1', liningId: 'LINER-25' });
    const thick = execute(doc, 'import_hvac_spec', {
      spec: { ...GALV_SPEC, coverings: [{ ...COVERINGS[0], thicknessMm: 60 }] },
      replace: true,
    });
    expect(thick.summary).toContain('re-derived');
    const broken = onlyRun(thick.document).broken;
    expect(broken?.code).toBe('HVC_COVERING_INVALID');
    const check = data<{ findings: Array<{ code: string }> }>(thick.document, 'check_hvac', {});
    expect(check.findings.map((finding) => finding.code)).toContain('HVC_RUN_BROKEN');
  });

  it('route_duct takes the covering ids; an unknown row or a lining that fills the duct is refused', () => {
    const route = (extra: Record<string, unknown>, size: number = 400, doc = coveredDoc()): CadDocument | string => {
      const result = execute(doc, 'route_duct', {
        systemId: 'SA-1',
        specId: 'GALV-LP',
        shape: 'round',
        size: { diameterMm: size },
        from: { point: [0, 0, 0] },
        legs: [{ direction: '+X', length: 3000 }],
        ...extra,
      });
      return result.rejected === true ? (result.error?.code ?? '') : result.document;
    };
    const doc = route({ liningId: 'LINER-25', insulationId: 'WOOL-50' }) as CadDocument;
    expect(onlyRun(doc)).toMatchObject({ liningId: 'LINER-25', insulationId: 'WOOL-50' });
    expect(route({ liningId: 'NOPE' })).toBe('HVC_COVERING_INVALID');
    expect(route({ insulationId: 'LINER-25' })).toBe('HVC_COVERING_INVALID');
    const thin = apply(coveredDoc(), 'import_hvac_spec', {
      spec: { ...GALV_SPEC, roundSizesMm: [40, ...GALV_SPEC.roundSizesMm], coverings: COVERINGS },
      replace: true,
    });
    expect(route({ liningId: 'LINER-25' }, 40, thin)).toBe('HVC_COVERING_INVALID');
  });

  it('is pure', () => {
    const doc = mainDoc({ diameterMm: 400 }, coveredDoc());
    expectPure(doc, () => execute(doc, 'set_duct_covering', { systemId: 'SA-1', liningId: 'LINER-25' }));
  });
});

describe('flow, sizing and pressure drop use the free section', () => {
  const lined = (id: string, size = 400): CadDocument =>
    apply(terminalDoc(mainDoc({ diameterMm: size }, coveredDoc())), 'set_duct_covering', { systemId: 'SA-1', liningId: id });

  it('hvac_pressure_drop: friction on the free diameter with the lining roughness equals the Darcy gradient x length', () => {
    const plain = data<{ paths: Array<{ straightPa: number; fittingPa: number }> }>(lined('LINER-25'), 'hvac_pressure_drop', {
      systemId: 'SA-1',
    });
    const bare = data<{ paths: Array<{ straightPa: number; fittingPa: number }> }>(
      terminalDoc(mainDoc({ diameterMm: 400 }, coveredDoc())),
      'hvac_pressure_drop',
      { systemId: 'SA-1' },
    );
    const free = ductFlow(1, { shape: 'round', diameterMm: 350 }, STANDARD_AIR, 1.5);
    expect(plain.paths[0]?.straightPa).toBeCloseTo((free.gradientPaPerM * 12000) / 1000, 6);
    expect(plain.paths[0]?.straightPa).toBeGreaterThan(bare.paths[0]?.straightPa as number);
    expect(plain.paths[0]?.fittingPa).toBeCloseTo(2 * 0.22 * free.velocityPressurePa, 6);
    const smooth = ductFlow(1, { shape: 'round', diameterMm: 380 }, STANDARD_AIR, 0.09);
    const smoothData = data<{ paths: Array<{ straightPa: number }> }>(lined('LINER-SMOOTH'), 'hvac_pressure_drop', { systemId: 'SA-1' });
    expect(smoothData.paths[0]?.straightPa).toBeCloseTo((smooth.gradientPaPerM * 12000) / 1000, 6);
  });

  it('size_ducts sizes the sheet so the FREE section meets the target (lining roughness)', () => {
    const doc = apply(terminalDoc(mainDoc('auto', coveredDoc())), 'set_duct_covering', { systemId: 'SA-1', liningId: 'LINER-25' });
    const result = ok(doc, 'size_ducts', { systemId: 'SA-1', method: 'equal_friction', targetPaPerM: 1 });
    const exact = equalFrictionDiameter(1, 1, STANDARD_AIR, 1.5);
    const row = (result.data as { runs: Array<Record<string, unknown>> }).runs[0] as Record<string, number | string>;
    expect(row['exactDiameterMm']).toBeCloseTo(exact, 6);
    const sheet = GALV_SPEC.roundSizesMm.find((size) => size - 50 >= exact) as number;
    expect(row['diameterMm']).toBe(sheet);
    expect(row['freeLabel']).toBe(`Ø${sheet - 50}`);
    const gradient = ductFlow(1, { shape: 'round', diameterMm: sheet - 50 }, STANDARD_AIR, 1.5).gradientPaPerM;
    expect(row['gradientPaPerM']).toBeCloseTo(gradient, 9);
    expect(gradient).toBeLessThanOrEqual(1);
    expect(onlyRun(result.document).section).toEqual({ shape: 'round', diameterMm: sheet });
  });

  it('sizes rect runs and transport velocity on the free section', () => {
    let doc = apply(coveredDoc(), 'route_duct', {
      systemId: 'SA-1',
      specId: 'GALV-LP',
      shape: 'rect',
      size: 'auto',
      from: { point: [0, 0, 0] },
      legs: [{ direction: '+X', length: 3000 }],
      liningId: 'LINER-25',
    });
    doc = terminalDoc(doc, 0.5);
    const rect = (
      ok(doc, 'size_ducts', { systemId: 'SA-1', method: 'velocity', maxVelocityMs: 6 }).data as { runs: Array<Record<string, number>> }
    ).runs[0];
    const free = ((rect?.['widthMm'] as number) - 50) * ((rect?.['depthMm'] as number) - 50) * 1e-6;
    expect(0.5 / free).toBeLessThanOrEqual(6 + 1e-9);
    const round = apply(terminalDoc(mainDoc('auto', coveredDoc()), 0.5), 'set_duct_covering', { systemId: 'SA-1', liningId: 'LINER-25' });
    const transport = (
      ok(round, 'size_ducts', { systemId: 'SA-1', method: 'transport_velocity', minVelocityMs: 10 }).data as {
        runs: Array<Record<string, number>>;
      }
    ).runs[0];
    expect(0.5 / ((Math.PI / 4) * (((transport?.['diameterMm'] as number) - 50) / 1000) ** 2)).toBeGreaterThanOrEqual(10 - 1e-9);
  });

  it('check_hvac uses the free-section velocity: a lining pushes a run over the spec limit', () => {
    const codes = (doc: CadDocument): string[] =>
      data<{ findings: Array<{ code: string }> }>(doc, 'check_hvac', {}).findings.map((finding) => finding.code);
    const bare = terminalDoc(mainDoc({ diameterMm: 450 }, coveredDoc()));
    expect(codes(bare)).not.toContain('HVC_VELOCITY_HIGH');
    expect(codes(apply(bare, 'set_duct_covering', { systemId: 'SA-1', liningId: 'LINER-25' }))).not.toContain('HVC_VELOCITY_HIGH');
    const tight = apply(terminalDoc(mainDoc({ diameterMm: 400 }, coveredDoc()), 1.2), 'set_duct_covering', {
      systemId: 'SA-1',
      liningId: 'LINER-25',
    });
    expect(codes(tight)).toContain('HVC_VELOCITY_HIGH');
  });

  it('a spec without a source on a covering row is HVC_SPEC_UNVERIFIED', () => {
    const doc = terminalDoc(mainDoc({ diameterMm: 450 }, coveredDoc()));
    const unverified = data<{ findings: Array<{ code: string; message: string }> }>(doc, 'check_hvac', {}).findings.find(
      (finding) => finding.code === 'HVC_SPEC_UNVERIFIED',
    );
    expect(unverified?.message).toContain('covering LINER-SMOOTH');
  });
});

describe('takeoff, clash envelope, IFC, persistence', () => {
  const covered = (): CadDocument =>
    apply(terminalDoc(mainDoc({ diameterMm: 400 }, coveredDoc())), 'set_duct_covering', {
      systemId: 'SA-1',
      liningId: 'LINER-25',
      insulationId: 'WOOL-50',
    });

  it('hvac_takeoff reports insulation and lining area by type (sheet perimeter x corner-to-corner length)', () => {
    const takeoff = data<{
      coverings: Array<{ kind: string; id: string; areaM2: number; thicknessMm: number; runs: number }>;
      totalInsulationM2: number;
      totalLiningM2: number;
      runs: Array<{ liningId?: string; insulationId?: string }>;
    }>(covered(), 'hvac_takeoff', {});
    const area = (Math.PI * 0.4 * 12000) / 1000;
    expect(takeoff.totalInsulationM2).toBeCloseTo(area, 9);
    expect(takeoff.totalLiningM2).toBeCloseTo(area, 9);
    expect(takeoff.coverings).toHaveLength(2);
    expect(takeoff.coverings.find((row) => row.id === 'WOOL-50')).toMatchObject({ kind: 'insulation', thicknessMm: 50, runs: 1 });
    expect(takeoff.runs[0]).toMatchObject({ liningId: 'LINER-25', insulationId: 'WOOL-50' });
    expect(execute(covered(), 'hvac_takeoff', {}).summary).toContain('insulation');
    const bare = data<{ coverings: unknown[]; totalInsulationM2: number }>(terminalDoc(mainDoc({ diameterMm: 400 })), 'hvac_takeoff', {});
    expect(bare.coverings).toEqual([]);
    expect(bare.totalInsulationM2).toBe(0);
  });

  it('adds an insulation envelope body per segment and elbow chord, grown by the insulation thickness, sheet bodies unchanged', () => {
    const doc = covered();
    const bodies = externalBodies(doc).filter((body) => body.group.startsWith('duct-'));
    const envelopes = bodies.filter((body) => body.kind === 'envelope');
    const solids = bodies.filter((body) => body.kind === 'solid');
    const run = onlyRun(doc).id;
    expect(envelopes.map((body) => body.id)).toContain(`${run}/ins-seg-0`);
    expect(envelopes.some((body) => body.id.startsWith(`${run}/ins-elbow-`))).toBe(true);
    const sheet = solids.find((body) => body.id === `${run}/seg-0`);
    const wool = envelopes.find((body) => body.id === `${run}/ins-seg-0`);
    expect(sheet?.box.half[0]).toBeCloseTo(200, 9);
    expect(wool?.box.half[0]).toBeCloseTo(250, 9);
    expect(wool?.box.half[2]).toBeCloseTo(sheet?.box.half[2] as number, 9);
    expect(wool?.connectedTo).toEqual(sheet?.connectedTo);
    const bare = externalBodies(terminalDoc(mainDoc({ diameterMm: 400 }))).filter((body) => body.group.startsWith('duct-'));
    expect(bare.some((body) => body.kind === 'envelope')).toBe(false);
  });

  it('an insulated branch connects its envelope to the parent bodies, an insulated duct hits a nearby wall as an insulation clash', () => {
    let doc = apply(coveredDoc(), 'route_duct', {
      systemId: 'SA-1',
      specId: 'GALV-LP',
      shape: 'round',
      size: { diameterMm: 400 },
      from: { point: [2500, 0, 1500] },
      legs: [{ direction: '+X', length: 4000 }],
      insulationId: 'WOOL-50',
    });
    const main = onlyRun(doc).id;
    doc = apply(doc, 'route_duct', {
      systemId: 'SA-1',
      specId: 'GALV-LP',
      shape: 'round',
      size: { diameterMm: 250 },
      from: { run: main, atMm: 2000 },
      legs: [{ direction: '-Y', length: 2000 }],
      insulationId: 'WOOL-50',
    });
    const branch = getHvac(doc).runOrder[1] as string;
    const bodies = externalBodies(doc);
    expect(bodies.find((body) => body.id === `${branch}/ins-seg-0`)?.connectedTo).toEqual(
      expect.arrayContaining([`${main}/seg-0`, `${main}/ins-seg-0`]),
    );
    doc = apply(doc, 'draw_walls', {
      points: [
        [3000, 290],
        [6000, 290],
      ],
      thickness: 100,
      height: 3000,
    });
    const clashes = data<{ clashes: Array<{ kind: string; a: string; b: string }> }>(doc, 'check_clashes', {});
    const ducts = clashes.clashes.filter((clash) => clash.a.startsWith('duct-') || clash.b.startsWith('duct-'));
    expect(ducts.length).toBeGreaterThan(0);
    expect(ducts.every((clash) => clash.kind === 'insulation')).toBe(true);
    expect(ducts.some((clash) => clash.a.includes('/seg-') || clash.b.includes('/seg-'))).toBe(false);
  });

  it('exports an IfcCovering per segment and fitting with IfcRelCoversBldgElements, a layer set and a property set', () => {
    const content = (execute(covered(), 'export_ifc', {}).data as { ifc: string }).ifc;
    expect(content).toContain('IFCCOVERING(');
    expect(content).toContain('.INSULATION.');
    expect(content).toContain("'LINING'");
    expect(content).toContain('IFCRELCOVERSBLDGELEMENTS');
    expect(content).toContain('IFCMATERIALLAYERSET');
    expect(content).toContain('Pset_llullHvacCovering');
    expect(content).toContain('IFCRELASSOCIATESMATERIAL');
    expect(content).toContain("'maker data sheet (test)'");
    const bare = (execute(terminalDoc(mainDoc({ diameterMm: 400 })), 'export_ifc', {}).data as { ifc: string }).ifc;
    expect(bare).not.toContain('IFCCOVERING(');
  });

  it('round-trips through a saved file; a reference to a missing row or a lining that fills the duct is rejected on load', () => {
    const doc = covered();
    const loaded = deserializeDocument(serializeDocument(doc));
    expect(getHvac(loaded)).toEqual(getHvac(doc));
    expect(onlyRun(loaded).liningId).toBe('LINER-25');
    const good = getHvac(doc);
    const run = onlyRun(doc);
    expect(hvacErrors(good)).toEqual([]);
    expect(hvacErrors({ ...good, runs: { ...good.runs, [run.id]: { ...run, liningId: 'NOPE' } } })[0]).toContain('liningId');
    expect(hvacErrors({ ...good, runs: { ...good.runs, [run.id]: { ...run, insulationId: 'NOPE' } } })[0]).toContain('insulationId');
    expect(hvacErrors({ ...good, runs: { ...good.runs, [run.id]: { ...run, section: { shape: 'round', diameterMm: 40 } } } })[0]).toContain(
      'no free section',
    );
  });
});
