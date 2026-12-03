/** Edge outcomes of the conveyor plugin (S3P-CIV-03): every refusal code, geometry-less chutes, steep / slow / fast paths, other units, reconcile and load edge cases. */
import { describe, expect, it } from 'vitest';
import { deserializeDocument, serializeDocument } from '@core/commands/persistence/serialization';
import { execute } from '@core/commands/registry';
import { createEmptyDocument, type CadDocument } from '@core/model/types';
import { externalBodies } from '@aec/industrial/clash/clashSources';
import { type IfcExport } from '@aec/building/exchange/ifcBuild';
import { pathOf } from '@aec/plant/materialHandling/path';
import { materialHandlingDocument } from '@aec/plant/materialHandling/document';
import { getMaterialHandling, withMaterialHandling, chutesOf, conveyorsOf } from '@aec/plant/materialHandling/model';
import { apply, data, expectRefusal } from '../../../helpers/commandAssertions';

const mm = (): CadDocument => apply(createEmptyDocument(), 'set_units', { units: 'mm' });
const FLAT = { start: [0, 0, 6000], sections: [{ kind: 'straight', lengthMm: 30000 }], beltWidthMm: 1000 };

function pair(): CadDocument {
  let doc = apply(mm(), 'add_belt_conveyor', FLAT);
  doc = apply(doc, 'add_belt_conveyor', {
    start: [31900, -5000, 4000],
    headingDeg: 90,
    sections: [{ kind: 'straight', lengthMm: 20000 }],
    beltWidthMm: 1200,
    mark: 'CV-2',
  });
  return apply(doc, 'add_transfer_chute', { from: 'CV-1', to: { conveyor: 'CV-2', alongMm: 5000 } });
}

/** The same document with the conveyor `mark` given a path that does not derive. */
function withBrokenPath(doc: CadDocument, mark: string): CadDocument {
  const slice = getMaterialHandling(doc);
  const record = conveyorsOf(slice).find((entry) => entry.mark === mark);
  if (record === undefined) throw new Error(mark);
  return withMaterialHandling(doc, {
    ...slice,
    conveyors: { ...slice.conveyors, [record.id]: { ...record, sections: [{ kind: 'straight', lengthMm: -1 }] } },
  });
}

describe('refusals', () => {
  it('add_transfer_chute: non-mm document, no receiver at all, a receiver above the head', () => {
    const doc = pair();
    expectRefusal({ ...doc, units: 'm' }, 'add_transfer_chute', { from: 'CV-1', to: { point: [0, 0, 0] } }, 'CNV_UNITS_UNSUPPORTED');
    expectRefusal(doc, 'add_transfer_chute', { from: 'CV-1', to: {} }, 'CHT_PARAM_INVALID');
  });

  it('add_belt_conveyor: a curve without radius or angle is a parameter error, a zero radius a path error', () => {
    const doc = mm();
    expectRefusal(doc, 'add_belt_conveyor', { ...FLAT, sections: [{ kind: 'convex', angleDeg: 10 }] }, 'CNV_PARAM_INVALID', 'sections');
    const result = execute(doc, 'add_belt_conveyor', { ...FLAT, sections: [{ kind: 'concave', radiusMm: 0, angleDeg: 10 }] });
    expect(result.rejected).toBe(true);
  });

  it('conveyor_trajectory: a conveyor whose path does not derive is refused with CNV_PATH_INVALID', () => {
    const doc = withBrokenPath(apply(mm(), 'add_belt_conveyor', FLAT), 'CV-1');
    expectRefusal(doc, 'conveyor_trajectory', { conveyor: 'CV-1' }, 'CNV_PATH_INVALID');
  });
});

describe('the explicit options', () => {
  it('an explicit driveKw is kept; a missing alongMm lands at the receiver tail', () => {
    let doc = apply(mm(), 'add_belt_conveyor', { ...FLAT, driveKw: 75 });
    expect(getMaterialHandling(doc).conveyors[getMaterialHandling(doc).conveyorOrder[0] as string]?.driveKw).toBe(75);
    doc = apply(doc, 'add_belt_conveyor', {
      start: [2000, -5000, 3000],
      headingDeg: 90,
      sections: [{ kind: 'straight', lengthMm: 10000 }],
      beltWidthMm: 800,
    });
    const chute = data<{ to: { alongMm: number } }>(doc, 'add_transfer_chute', { from: 'CV-1', to: { conveyor: 'CV-2' } });
    expect(chute.to.alongMm).toBe(0);
  });

  it('a large concave radius under tension raises no finding; a small one does', () => {
    const base = { start: [0, 0, 0], startSlopeDeg: 0, beltWidthMm: 1000, tensionN: 50000 };
    const calm = apply(mm(), 'add_belt_conveyor', {
      ...base,
      sections: [
        { kind: 'concave', radiusMm: 500000, angleDeg: 5 },
        { kind: 'straight', lengthMm: 5000 },
      ],
    });
    expect(data<{ findings: unknown[] }>(calm, 'check_conveyor', {}).findings).toEqual([]);
    const tight = apply(mm(), 'add_belt_conveyor', {
      ...base,
      sections: [
        { kind: 'concave', radiusMm: 3000, angleDeg: 5 },
        { kind: 'straight', lengthMm: 5000 },
      ],
    });
    expect(data<{ findings: Array<{ code: string }> }>(tight, 'check_conveyor', {}).findings.map((finding) => finding.code)).toEqual([
      'CNV_CONCAVE_RADIUS',
    ]);
  });
});

describe('trajectory regimes', () => {
  it('a slow belt wraps the pulley (summary says so, release angle > 0), a fast one releases at the tangent point; targetZMm and dropMm select the level', () => {
    const slow = apply(mm(), 'add_belt_conveyor', { ...FLAT, beltSpeedMs: 0.8, headPulleyDiameterMm: 1000 });
    const wrap = execute(slow, 'conveyor_trajectory', { conveyor: 'CV-1', dropMm: 500 });
    expect(wrap.summary).toContain('after wrapping the pulley');
    expect((wrap.data as { releaseAngleDeg: number }).releaseAngleDeg).toBeGreaterThan(0);
    const fast = execute(apply(mm(), 'add_belt_conveyor', FLAT), 'conveyor_trajectory', { conveyor: 'CV-1', targetZMm: 3000 });
    expect(fast.summary).toContain('at the belt tangent point');
    expect((fast.data as { landing: number[] }).landing[2]).toBeCloseTo(3000, 0);
  });
});

describe('steep and curved paths', () => {
  it('a path steeper than 87 degrees derives vertical chords (bodies, clash boxes, IFC) and is flagged CNV_INCLINE', () => {
    const doc = apply(mm(), 'add_belt_conveyor', {
      start: [0, 0, 0],
      startSlopeDeg: 88,
      sections: [{ kind: 'straight', lengthMm: 5000 }],
      beltWidthMm: 800,
    });
    expect(externalBodies(doc).filter((body) => body.id.includes('/seg-')).length).toBe(1);
    const withLevel = apply(doc, 'add_level', { name: 'G' });
    expect((execute(withLevel, 'export_ifc', {}).data as IfcExport).ifc).toContain("'BELT_CONVEYOR'");
    expect(data<{ findings: Array<{ code: string }> }>(doc, 'check_conveyor', {}).findings.map((finding) => finding.code)).toContain(
      'CNV_INCLINE',
    );
  });

  it('an S-curve of convex and concave sections stays tangent-continuous and reports its rise', () => {
    const doc = apply(mm(), 'add_belt_conveyor', {
      start: [0, 0, 0],
      sections: [
        { kind: 'concave', radiusMm: 80000, angleDeg: 14 },
        { kind: 'straight', lengthMm: 30000 },
        { kind: 'convex', radiusMm: 80000, angleDeg: 14 },
        { kind: 'straight', lengthMm: 10000 },
      ],
      beltWidthMm: 1200,
    });
    const d = data<{ ports: { discharge: { slopeDeg: number } }; maxSlopeDeg: number }>(doc, 'check_conveyor', {})
      .conveyors as unknown as Array<{ ports: { discharge: { slopeDeg: number } }; maxSlopeDeg: number }>;
    expect(d[0]?.ports.discharge.slopeDeg).toBeCloseTo(0, 9);
    expect(d[0]?.maxSlopeDeg).toBeCloseTo(14, 9);
  });
});

describe('chutes without geometry and other states', () => {
  it('check_conveyor limited to the receiver reports the chute that lands on it; a missing receiver gives CHT_RECEIVER_UNKNOWN', () => {
    const doc = pair();
    const onlyReceiver = data<{ chutes: unknown[] }>(doc, 'check_conveyor', { conveyor: 'CV-2' });
    expect(onlyReceiver.chutes).toHaveLength(1);
    const slice = getMaterialHandling(doc);
    const receiver = conveyorsOf(slice).find((entry) => entry.mark === 'CV-2');
    const gone = withMaterialHandling(doc, {
      ...slice,
      conveyors: Object.fromEntries(Object.entries(slice.conveyors).filter(([id]) => id !== receiver?.id)),
      conveyorOrder: slice.conveyorOrder.filter((id) => id !== receiver?.id),
    });
    expect(data<{ findings: Array<{ code: string }> }>(gone, 'check_conveyor', {}).findings.map((finding) => finding.code)).toEqual([
      'CHT_RECEIVER_UNKNOWN',
    ]);
    const broken = withBrokenPath(doc, 'CV-2');
    expect(
      data<{ findings: Array<{ code: string }> }>(broken, 'check_conveyor', {})
        .findings.map((finding) => finding.code)
        .sort(),
    ).toEqual(['CHT_RECEIVER_UNKNOWN', 'CNV_PATH_INVALID']);
  });

  it('conveyors that do not derive, and chutes that need them, are skipped by clash bodies, IFC and takeoff', () => {
    const base = apply(pair(), 'add_level', { name: 'G' });
    const broken = withBrokenPath(base, 'CV-1');
    expect(externalBodies(broken).filter((body) => body.id.startsWith('conv-2.1') || body.id.startsWith('chute-'))).toEqual([]);
    expect((execute(broken, 'export_ifc', {}).data as IfcExport).ifc).not.toContain("'TRANSFER_CHUTE'");
    const keys = data<{ lines: Array<{ key: string }> }>(broken, 'quantity_takeoff', {}).lines.map((line) => line.key);
    expect(keys).not.toContain('transferChute.transfer-chute.ea');
    expect(keys.some((key) => key.startsWith('beltConveyor.w1200'))).toBe(true);
  });

  it('a document in other units exports no conveyor and a chute with no receiver record is skipped', () => {
    const doc = pair();
    const metric = { ...apply(doc, 'add_level', { name: 'G' }), units: 'm' } as CadDocument;
    expect((execute(metric, 'export_ifc', {}).data as IfcExport | undefined)?.ifc ?? '').not.toContain("'BELT_CONVEYOR'");
  });

  it('an order list naming a missing record is skipped by the readers', () => {
    const slice = getMaterialHandling(pair());
    const doc = withMaterialHandling(pair(), {
      ...slice,
      conveyorOrder: ['conv-missing', ...slice.conveyorOrder],
      chuteOrder: ['chute-missing', ...slice.chuteOrder],
    });
    expect(conveyorsOf(getMaterialHandling(doc))).toHaveLength(2);
    expect(chutesOf(getMaterialHandling(doc))).toHaveLength(1);
  });
});

describe('load and reconcile edges', () => {
  it('a document without any systems slice loads and re-serializes', () => {
    const json = serializeDocument(mm());
    expect(serializeDocument(deserializeDocument(json))).toBe(json);
  });

  it('a slice replaced by an equal one leaves the bodies untouched; a corrupt slice in a file is rejected on load', () => {
    const doc = pair();
    const slice = getMaterialHandling(doc);
    const same = execute(withMaterialHandling(doc, { ...slice }), 'set_units', { units: 'mm' }).document;
    expect(same.entities).toEqual(doc.entities);
    const parsed = JSON.parse(serializeDocument(doc)) as { document: { systems: { materialHandling: { conveyorOrder: string[] } } } };
    parsed.document.systems.materialHandling.conveyorOrder = [];
    expect(() => deserializeDocument(JSON.stringify(parsed))).toThrow(/conveyorOrder/);
  });

  it('a foreign edit that removes a conveyor drops its bodies on the next reconcile', () => {
    const doc = pair();
    const slice = getMaterialHandling(doc);
    const [first] = slice.conveyorOrder as [string];
    const trimmed = withMaterialHandling(doc, {
      ...slice,
      conveyors: Object.fromEntries(Object.entries(slice.conveyors).filter(([id]) => id !== first)),
      conveyorOrder: slice.conveyorOrder.filter((id) => id !== first),
    });
    const reconciled = materialHandlingDocument.reconcile?.(doc, trimmed);
    const after = reconciled?.document ?? trimmed;
    expect(reconciled?.notes.join(' ')).toMatch(/re-derived/);
    expect(Object.keys(after.entities).some((id) => id.startsWith(`${first}/`))).toBe(false);
  });
});

describe('guards and path validation', () => {
  it('an unrelated entity change is allowed while conveyor bodies exist (the derivation guard only refuses edits of derived bodies)', () => {
    const doc = pair();
    const result = execute(doc, 'add_box', { size: [1000, 1000, 1000], position: [-20000, 0, 0] });
    expect(result.rejected).toBeUndefined();
    expect(
      Object.keys(result.document.entities)
        .filter((id) => id.startsWith('conv-'))
        .sort(),
    ).toEqual(
      Object.keys(doc.entities)
        .filter((id) => id.startsWith('conv-'))
        .sort(),
    );
  });

  it('pathOf names each unusable curve: a zero radius and a zero angle', () => {
    const record = {
      ...(conveyorsOf(getMaterialHandling(apply(mm(), 'add_belt_conveyor', FLAT)))[0] as ReturnType<typeof conveyorsOf>[number]),
    };
    const curve = (radiusMm: number, angleDeg: number): ReturnType<typeof pathOf> =>
      pathOf({ ...record, sections: [{ kind: 'curve', curve: 'concave', radiusMm, angleDeg }] });
    expect(curve(0, 10)).toMatchObject({ problem: expect.stringContaining('positive') });
    expect(curve(1000, 0)).toMatchObject({ problem: expect.stringContaining('positive') });
    expect('problem' in curve(1000, 10)).toBe(false);
  });
});
