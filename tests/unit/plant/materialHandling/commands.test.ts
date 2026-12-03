/** add_belt_conveyor, check_conveyor, conveyor_trajectory, add_transfer_chute (S3P-CIV-03): happy path, refusals, purity, findings, replace-by-mark. */
import { describe, expect, it } from 'vitest';
import { createEmptyDocument, type CadDocument } from '@core/model/types';
import { execute } from '@core/commands/registry';
import { crossSection, capacity } from '@aec/plant/materialHandling/beltMath';
import { getMaterialHandling } from '@aec/plant/materialHandling/model';
import { apply, data, expectRefusal } from '../../../helpers/commandAssertions';

const metres = (): CadDocument => apply(createEmptyDocument(), 'set_units', { units: 'm' });
const mm = (): CadDocument => apply(createEmptyDocument(), 'set_units', { units: 'mm' });

const INCLINE = {
  start: [0, 0, 0],
  sections: [
    { kind: 'straight', lengthMm: 20000 },
    { kind: 'concave', radiusMm: 60000, angleDeg: 12 },
    { kind: 'straight', lengthMm: 40000 },
    { kind: 'convex', radiusMm: 40000, angleDeg: 12 },
    { kind: 'straight', lengthMm: 10000 },
  ],
  beltWidthMm: 1000,
};

interface ConveyorData {
  id: string;
  mark: string;
  lengthMm: number;
  riseMm: number;
  maxSlopeDeg: number;
  capacity: { tph: number; m3h: number };
  crossSection: { areaMm2: number };
  ports: { inlet: { at: string; point: number[] }; discharge: { at: string; point: number[] } };
  findings: Array<{ code: string }>;
  bodyIds: string[];
  replaced: boolean;
  driveKw: number;
}

describe('add_belt_conveyor', () => {
  it('adds a conveyor with its path, capacity from the closed form, ports and derived bodies', () => {
    const doc = mm();
    const result = execute(doc, 'add_belt_conveyor', INCLINE);
    expect(result.rejected).toBeUndefined();
    const d = result.data as ConveyorData;
    const section = crossSection(1000, 35, 25);
    expect(d.crossSection.areaMm2).toBeCloseTo(section.areaMm2, 0);
    expect(d.capacity.tph).toBeCloseTo(capacity(section, 2.5, 800, 12, 25).tph, 1);
    expect(d.maxSlopeDeg).toBe(12);
    expect(d.lengthMm).toBeCloseTo(20000 + (60000 * (12 * Math.PI)) / 180 + 40000 + (40000 * (12 * Math.PI)) / 180 + 10000, 0);
    expect(d.ports.inlet).toMatchObject({ at: 'tail', point: [0, 0, 0] });
    expect(d.ports.discharge.at).toBe('head');
    const k = Math.PI / 180;
    expect(d.riseMm).toBeCloseTo(60000 * (1 - Math.cos(12 * k)) + 40000 * Math.sin(12 * k) + 40000 * (1 - Math.cos(12 * k)), 1);
    expect(d.bodyIds).toEqual([`${d.id}/belt`, `${d.id}/drive`, `${d.id}/head`, `${d.id}/idlers`, `${d.id}/stringer`, `${d.id}/tail`]);
    expect(result.affected).toEqual([d.id, ...d.bodyIds]);
    for (const id of d.bodyIds) expect(result.document.entities[id]?.kind).toBe('mesh');
    expect(result.document.order).toEqual(expect.arrayContaining(d.bodyIds));
    expect(d.findings).toEqual([]);
    expect(d.driveKw).toBeGreaterThan(0);
    expect(getMaterialHandling(result.document).conveyorOrder).toEqual([d.id]);
    expect(d.mark).toBe('CV-1');
  });

  it('is pure and a second call with the same mark replaces the conveyor, keeping its id', () => {
    const doc = mm();
    const before = JSON.stringify(doc);
    const first = execute(doc, 'add_belt_conveyor', { ...INCLINE, mark: 'CV-9' });
    expect(JSON.stringify(doc)).toBe(before);
    const id = (first.data as ConveyorData).id;
    const again = execute(first.document, 'add_belt_conveyor', { ...INCLINE, mark: 'CV-9', beltWidthMm: 1200 });
    expect((again.data as ConveyorData).id).toBe(id);
    expect((again.data as ConveyorData).replaced).toBe(true);
    expect(getMaterialHandling(again.document).conveyorOrder).toEqual([id]);
    expect(getMaterialHandling(again.document).conveyors[id]?.beltWidthMm).toBe(1200);
  });

  it('refuses a non-mm document, a non-standard width, a bad troughing angle, a bad section and an impossible path', () => {
    const doc = mm();
    expectRefusal(metres(), 'add_belt_conveyor', INCLINE, 'CNV_UNITS_UNSUPPORTED');
    expectRefusal(doc, 'add_belt_conveyor', { ...INCLINE, beltWidthMm: 1001 }, 'CNV_WIDTH_INVALID', 'beltWidthMm');
    expectRefusal(doc, 'add_belt_conveyor', { ...INCLINE, troughDeg: 33 }, 'CNV_PARAM_INVALID', 'troughDeg');
    expectRefusal(doc, 'add_belt_conveyor', { ...INCLINE, sections: [{ kind: 'straight' }] }, 'CNV_PARAM_INVALID', 'sections');
    expectRefusal(
      doc,
      'add_belt_conveyor',
      { ...INCLINE, sections: [{ kind: 'concave', radiusMm: 1000 }] },
      'CNV_PARAM_INVALID',
      'sections',
    );
    expectRefusal(
      doc,
      'add_belt_conveyor',
      { ...INCLINE, sections: [{ kind: 'concave', radiusMm: 1000, angleDeg: 95 }] },
      'CNV_PATH_INVALID',
      'sections',
    );
    const invalid = execute(doc, 'add_belt_conveyor', { ...INCLINE, sections: [] });
    expect(invalid.rejected).toBe(true);
    expect(invalid.document).toBe(doc);
  });

  it('accepts the CEMA widths and the explicit material, density and surcharge overrides', () => {
    const doc = apply(mm(), 'add_belt_conveyor', {
      ...INCLINE,
      beltWidthMm: 914,
      material: 'iron_ore',
      densityKgM3: 2500,
      surchargeDeg: 18,
    });
    const record = Object.values(getMaterialHandling(doc).conveyors)[0];
    expect(record).toMatchObject({ beltWidthMm: 914, material: 'iron_ore', densityKgM3: 2500, surchargeDeg: 18 });
  });
});

describe('check_conveyor findings', () => {
  it('flags a slope above the material maximum, a convex radius below the minimum, a capacity shortfall and a concave radius below the lift-off radius', () => {
    const steep = apply(mm(), 'add_belt_conveyor', {
      start: [0, 0, 0],
      startSlopeDeg: 20,
      sections: [
        { kind: 'straight', lengthMm: 30000 },
        { kind: 'convex', radiusMm: 5000, angleDeg: 10 },
        { kind: 'concave', radiusMm: 8000, angleDeg: 5 },
      ],
      beltWidthMm: 1000,
      requiredTph: 5000,
      tensionN: 120000,
    });
    const report = data<{ findings: Array<{ code: string; severity: string }>; counts: { error: number } }>(steep, 'check_conveyor', {});
    expect(report.findings.map((finding) => finding.code).sort()).toEqual([
      'CNV_CAPACITY',
      'CNV_CONCAVE_RADIUS',
      'CNV_CONVEX_RADIUS',
      'CNV_INCLINE',
    ]);
    expect(report.counts.error).toBe(4);
  });

  it('is quiet for a sound conveyor, can be limited to one conveyor and refuses an unknown one', () => {
    const doc = apply(apply(mm(), 'add_belt_conveyor', INCLINE), 'add_belt_conveyor', { ...INCLINE, start: [0, 5000, 0], mark: 'CV-B' });
    expect(data<{ findings: unknown[]; conveyors: unknown[] }>(doc, 'check_conveyor', {}).findings).toEqual([]);
    expect(data<{ conveyors: unknown[] }>(doc, 'check_conveyor', { conveyor: 'CV-B' }).conveyors).toHaveLength(1);
    expectRefusal(doc, 'check_conveyor', { conveyor: 'NOPE' }, 'CNV_UNKNOWN', 'conveyor');
    expectRefusal(metres(), 'check_conveyor', {}, 'CNV_UNITS_UNSUPPORTED');
  });

  it('is pure and reads the concave radius check only with a tension', () => {
    const doc = apply(mm(), 'add_belt_conveyor', {
      ...INCLINE,
      sections: [
        { kind: 'concave', radiusMm: 3000, angleDeg: 5 },
        { kind: 'straight', lengthMm: 5000 },
      ],
    });
    const before = JSON.stringify(doc);
    expect(data<{ findings: unknown[] }>(doc, 'check_conveyor', {}).findings).toEqual([]);
    expect(JSON.stringify(doc)).toBe(before);
  });
});

describe('conveyor_trajectory', () => {
  it('returns the stream from the head down to the drop, with the landing speed from energy', () => {
    const doc = apply(mm(), 'add_belt_conveyor', {
      start: [0, 0, 5000],
      sections: [{ kind: 'straight', lengthMm: 20000 }],
      beltWidthMm: 800,
    });
    const t = data<{
      points: number[][];
      landingSpeedMs: number;
      release: number[];
      landing: number[];
      tangentRelease: boolean;
      releaseAngleDeg: number;
    }>(doc, 'conveyor_trajectory', { conveyor: 'CV-1', dropMm: 2000 });
    expect(t.tangentRelease).toBe(true);
    expect(t.points).toHaveLength(25);
    expect(t.landing[2]).toBeCloseTo(3000, 0);
    expect(t.landingSpeedMs ** 2).toBeCloseTo(2.5 ** 2 + (2 * 9.80665 * ((t.release[2] as number) - (t.landing[2] as number))) / 1000, 3);
    expect(t.landing[1]).toBeCloseTo(0, 6);
    expect(t.landing[0]).toBeGreaterThan(t.release[0] as number);
  });

  it('refuses an unknown conveyor, a target above the release point and a non-mm document', () => {
    const doc = apply(mm(), 'add_belt_conveyor', {
      start: [0, 0, 5000],
      sections: [{ kind: 'straight', lengthMm: 20000 }],
      beltWidthMm: 800,
    });
    expectRefusal(doc, 'conveyor_trajectory', { conveyor: 'X' }, 'CNV_UNKNOWN', 'conveyor');
    expectRefusal(doc, 'conveyor_trajectory', { conveyor: 'CV-1', targetZMm: 9000 }, 'CHT_TARGET_ABOVE', 'targetZMm');
    expectRefusal(metres(), 'conveyor_trajectory', { conveyor: 'CV-1' }, 'CNV_UNITS_UNSUPPORTED');
  });
});
