/** Review round of S3P-CIV-03: belt-only lift-off radius, bounded inputs and loads, table-checked loads, unique marks, exact chute clash exemptions, self chute, delete commands, surcharge slope, load-centroid release. */
import { describe, expect, it } from 'vitest';
import { deserializeDocument, serializeDocument } from '@core/commands/persistence/serialization';
import { execute } from '@core/commands/registry';
import { createEmptyDocument, type CadDocument } from '@core/model/types';
import { externalBodies } from '@aec/industrial/clash/clashSources';
import { loadCentroidRadiusMm, crossSection } from '@aec/plant/materialHandling/beltMath';
import { chutesOf, conveyorsOf, getMaterialHandling } from '@aec/plant/materialHandling/model';
import { apply, data, expectRefusal } from '../../../helpers/commandAssertions';

const mm = (): CadDocument => apply(createEmptyDocument(), 'set_units', { units: 'mm' });
const FLAT = { start: [0, 0, 6000], sections: [{ kind: 'straight', lengthMm: 30000 }], beltWidthMm: 1000 };
const conv = (doc: CadDocument, extra: Record<string, unknown> = {}): CadDocument => apply(doc, 'add_belt_conveyor', { ...FLAT, ...extra });

function pair(): CadDocument {
  const doc = conv(conv(mm()), {
    start: [31900, -5000, 4000],
    headingDeg: 90,
    sections: [{ kind: 'straight', lengthMm: 20000 }],
    beltWidthMm: 1200,
    mark: 'CV-2',
  });
  return apply(doc, 'add_transfer_chute', { from: 'CV-1', to: { conveyor: 'CV-2', alongMm: 5000 } });
}

/** The saved text of `doc` with the first conveyor record patched. */
function patched(doc: CadDocument, patch: Record<string, unknown>): string {
  const parsed = JSON.parse(serializeDocument(doc)) as {
    document: { systems: { materialHandling: { conveyors: Record<string, Record<string, unknown>> } } };
  };
  const conveyors = parsed.document.systems.materialHandling.conveyors;
  const [id] = Object.keys(conveyors) as [string];
  conveyors[id] = { ...(conveyors[id] as Record<string, unknown>), ...patch };
  return JSON.stringify(parsed);
}

describe('concave lift-off radius (DIN 22101 / CEMA: belt mass only, steepest slope of the curve)', () => {
  it('R 20 m, T 20 kN, B 1000, slope 12 degrees: the minimum is 189.5 m and the curve is flagged', () => {
    const doc = conv(mm(), {
      sections: [
        { kind: 'straight', lengthMm: 10000 },
        { kind: 'concave', radiusMm: 20000, angleDeg: 12 },
        { kind: 'straight', lengthMm: 40000 },
      ],
      tensionN: 20000,
    });
    const finding = data<{ findings: Array<{ code: string; message: string }> }>(doc, 'check_conveyor', {}).findings.find(
      (entry) => entry.code === 'CNV_CONCAVE_RADIUS',
    );
    expect(finding?.message).toContain('189');
    expect(finding?.message).toContain('belt mass only');
    const roomy = conv(mm(), {
      sections: [
        { kind: 'straight', lengthMm: 10000 },
        { kind: 'concave', radiusMm: 200000, angleDeg: 12 },
        { kind: 'straight', lengthMm: 40000 },
      ],
      tensionN: 20000,
    });
    expect(data<{ findings: unknown[] }>(roomy, 'check_conveyor', {}).findings).toEqual([]);
  });
});

describe('bounded inputs and loads', () => {
  it.each([
    ['idlerSpacingMm', 1],
    ['idlerSpacingMm', 1e-9],
    ['idlerSpacingMm', 1e12],
    ['returnIdlerSpacingMm', 500],
    ['headPulleyDiameterMm', 1e-12],
    ['tailPulleyDiameterMm', 9000],
    ['beltSpeedMs', 100],
  ])('add_belt_conveyor refuses %s = %s', (field, value) => {
    expectRefusal(mm(), 'add_belt_conveyor', { ...FLAT, [field]: value }, 'CNV_PARAM_INVALID', field);
  });

  it('refuses a path longer than 5000 m and a coordinate beyond the model limit', () => {
    expectRefusal(
      mm(),
      'add_belt_conveyor',
      {
        ...FLAT,
        sections: [
          { kind: 'straight', lengthMm: 4_000_000 },
          { kind: 'straight', lengthMm: 4_000_000 },
        ],
      },
      'CNV_PARAM_INVALID',
      'sections',
    );
    expectRefusal(mm(), 'add_belt_conveyor', { ...FLAT, start: [0, 0, 1e12] }, 'CNV_PARAM_INVALID', 'start');
  });

  it.each([
    [{ idlerSpacingMm: 1e-9 }, /idlerSpacingMm/],
    [{ idlerSpacingMm: 1 }, /idlerSpacingMm/],
    [{ returnIdlerSpacingMm: 1e12 }, /returnIdlerSpacingMm/],
    [{ headPulleyDiameterMm: 1e-12 }, /headPulleyDiameterMm/],
    [{ beltSpeedMs: 1e12 }, /beltSpeedMs/],
    [
      {
        sections: [
          { kind: 'straight', lengthMm: 4_000_000 },
          { kind: 'straight', lengthMm: 4_000_000 },
        ],
      },
      /longer than the supported/,
    ],
  ])('a saved file with %j is refused on load', (patch, message) => {
    expect(() => deserializeDocument(patched(conv(mm()), patch))).toThrow(message);
  });

  it('a conveyor at the pitch bounds derives a bounded number of idler stations', () => {
    const doc = conv(mm(), { idlerSpacingMm: 300, returnIdlerSpacingMm: 1000 });
    expect(doc.entities[`${conveyorsOf(getMaterialHandling(doc))[0]?.id}/idlers`]).toBeDefined();
  });
});

describe('tables and marks are checked on load', () => {
  it.each([
    [{ troughDeg: 17 }, /troughing angle/],
    [{ beltWidthMm: 5 }, /belt width/],
    [{ beltWidthMm: 1001 }, /belt width/],
    [{ material: 'unobtanium' }, /systems.materialHandling/],
    [{ startSlopeDeg: 95 }, /startSlopeDeg/],
    [{ mark: '' }, /mark/],
  ])('%j is refused', (patch, message) => {
    expect(() => deserializeDocument(patched(conv(mm()), patch))).toThrow(message);
  });

  it('two conveyors with one mark, or a mark that is another record id, are refused', () => {
    const doc = conv(conv(mm()), { start: [0, 5000, 6000] });
    const slice = getMaterialHandling(doc);
    const [a, b] = slice.conveyorOrder as [string, string];
    const parsed = JSON.parse(serializeDocument(doc)) as {
      document: { systems: { materialHandling: { conveyors: Record<string, { mark: string }> } } };
    };
    parsed.document.systems.materialHandling.conveyors[b] = {
      ...(parsed.document.systems.materialHandling.conveyors[b] as { mark: string }),
      mark: 'CV-1',
    };
    expect(() => deserializeDocument(JSON.stringify(parsed))).toThrow(/mark CV-1 is used by/);
    parsed.document.systems.materialHandling.conveyors[b] = {
      ...(parsed.document.systems.materialHandling.conveyors[b] as { mark: string }),
      mark: a,
    };
    expect(() => deserializeDocument(JSON.stringify(parsed))).toThrow(/mark/);
  });
});

describe('marks', () => {
  it('the default mark is the first free CV-<n>: after an explicit CV-2 the next default is CV-1, then CV-3', () => {
    let doc = conv(mm(), { mark: 'CV-2' });
    doc = conv(doc, { start: [0, 5000, 6000] });
    doc = conv(doc, { start: [0, 9000, 6000] });
    expect(conveyorsOf(getMaterialHandling(doc)).map((record) => record.mark)).toEqual(['CV-2', 'CV-1', 'CV-3']);
  });

  it('refuses a mark equal to another conveyor id or chute id with CNV_MARK_DUPLICATE, keeps replace-by-mark', () => {
    const doc = pair();
    const [firstId] = getMaterialHandling(doc).conveyorOrder as [string];
    expectRefusal(doc, 'add_belt_conveyor', { ...FLAT, mark: firstId }, 'CNV_MARK_DUPLICATE', 'mark');
    const [chuteId] = getMaterialHandling(doc).chuteOrder as [string];
    expectRefusal(
      doc,
      'add_transfer_chute',
      { from: 'CV-1', to: { conveyor: 'CV-2', alongMm: 5000 }, mark: chuteId + 'x' === '' ? 'x' : chuteId },
      'CNV_MARK_DUPLICATE'.replace('CNV', 'CNV'),
      'mark',
    );
    const again = apply(doc, 'add_belt_conveyor', { ...FLAT, mark: 'CV-1', beltWidthMm: 1200 });
    expect(conveyorsOf(getMaterialHandling(again))).toHaveLength(2);
  });

  it('default chute marks skip taken ones', () => {
    let doc = pair();
    doc = apply(doc, 'add_transfer_chute', { from: 'CV-1', to: { point: [34000, 0, 3000] }, mark: 'TC-1' });
    doc = apply(doc, 'add_transfer_chute', { from: 'CV-1', to: { point: [34000, 0, 3000] } });
    expect(chutesOf(getMaterialHandling(doc)).map((chute) => chute.mark)).toEqual(['TC-1', 'TC-2']);
  });
});

describe('chute clash exemptions are exact', () => {
  it('a stream that falls through the receiver frame away from its landing is a clash; the landing stretch and the discharging head are not', () => {
    let doc = conv(mm());
    doc = conv(doc, { start: [20000, 0, 2000], startSlopeDeg: 15, sections: [{ kind: 'straight', lengthMm: 14000 }], mark: 'CV-2' });
    const withChute = apply(doc, 'add_transfer_chute', { from: 'CV-1', to: { conveyor: 'CV-2', alongMm: 0 } });
    const [chute] = chutesOf(getMaterialHandling(withChute));
    const bodies = externalBodies(withChute).filter((body) => body.id.startsWith(`${chute?.id}/seg-`));
    const exempt = bodies[0]?.connectedTo ?? [];
    expect(exempt.length).toBeGreaterThan(0);
    expect(exempt.every((id) => /\/seg-\d+$/.test(id))).toBe(true);
    expect(exempt.some((id) => id.startsWith(`${conveyorsOf(getMaterialHandling(withChute))[1]?.id}/seg-`))).toBe(true);
    const clashes = data<{ clashes: Array<{ a: string; b: string }> }>(withChute, 'check_clashes', {}).clashes;
    expect(clashes.some((clash) => clash.a.startsWith(`${chute?.id}/`) || clash.b.startsWith(`${chute?.id}/`))).toBe(true);
  });

  it('the scenario that lands on its receiver stays clean', () => {
    const doc = pair();
    const clashes = data<{ clashes: Array<{ a: string; b: string }> }>(doc, 'check_clashes', {}).clashes;
    expect(clashes).toEqual([]);
  });
});

describe('a chute needs another conveyor as receiver', () => {
  it('refuses a receiver that is the source conveyor', () => {
    const doc = conv(mm(), { startSlopeDeg: 10 });
    expectRefusal(doc, 'add_transfer_chute', { from: 'CV-1', to: { conveyor: 'CV-1', alongMm: 0 } }, 'CHT_PARAM_INVALID', 'to');
  });
});

describe('delete_conveyor and delete_transfer_chute', () => {
  it('deletes a conveyor without chutes: record, order and every derived body go, the rest stays; pure', () => {
    const doc = conv(conv(mm()), { start: [0, 5000, 6000] });
    const before = JSON.stringify(doc);
    const result = execute(doc, 'delete_conveyor', { conveyor: 'CV-1' });
    expect(JSON.stringify(doc)).toBe(before);
    expect(result.rejected, result.summary).toBeUndefined();
    const left = getMaterialHandling(result.document);
    expect(conveyorsOf(left).map((record) => record.mark)).toEqual(['CV-2']);
    const goneId = conveyorsOf(getMaterialHandling(doc))[0]?.id as string;
    expect(Object.keys(result.document.entities).some((id) => id.startsWith(`${goneId}/`))).toBe(false);
    expect(result.affected).toContain(goneId);
    expect(result.affected).toContain(`${goneId}/belt`);
    expect(Object.keys(result.document.entities).filter((id) => id.includes('/')).length).toBe(6);
  });

  it('refuses a conveyor that chutes touch, naming them; cascade deletes them too', () => {
    const doc = pair();
    const refused = expectRefusal(doc, 'delete_conveyor', { conveyor: 'CV-2' }, 'CNV_HAS_CHUTES', 'conveyor');
    expect(refused.summary).toContain('TC-1');
    const result = execute(doc, 'delete_conveyor', { conveyor: 'CV-1', cascade: true });
    expect(result.rejected).toBeUndefined();
    expect(chutesOf(getMaterialHandling(result.document))).toEqual([]);
    expect(conveyorsOf(getMaterialHandling(result.document)).map((record) => record.mark)).toEqual(['CV-2']);
    expect((result.data as { removed: { chutes: string[] } }).removed.chutes).toHaveLength(1);
  });

  it('delete_transfer_chute removes the chute and its hood only; unknown ids and non-mm documents are refused', () => {
    const doc = pair();
    const result = execute(doc, 'delete_transfer_chute', { chute: 'TC-1' });
    expect(result.rejected).toBeUndefined();
    expect(chutesOf(getMaterialHandling(result.document))).toEqual([]);
    expect(conveyorsOf(getMaterialHandling(result.document))).toHaveLength(2);
    expect(Object.keys(result.document.entities).some((id) => id.endsWith('/hood'))).toBe(false);
    expectRefusal(doc, 'delete_transfer_chute', { chute: 'NOPE' }, 'CHT_UNKNOWN', 'chute');
    expectRefusal(doc, 'delete_conveyor', { conveyor: 'NOPE' }, 'CNV_UNKNOWN', 'conveyor');
    const metric = apply(createEmptyDocument(), 'set_units', { units: 'm' });
    expectRefusal(metric, 'delete_conveyor', { conveyor: 'CV-1' }, 'CNV_UNITS_UNSUPPORTED');
    expectRefusal(metric, 'delete_transfer_chute', { chute: 'TC-1' }, 'CNV_UNITS_UNSUPPORTED');
  });

  it('the derivation guard points at the delete commands', () => {
    const doc = pair();
    const id = Object.keys(doc.entities).find((entityId) => entityId.endsWith('/belt')) as string;
    const result = execute(doc, 'move_entities', { ids: [id], delta: [100, 0, 0] });
    expect(result.summary).toContain('delete_conveyor');
    expect(result.summary).toContain('delete_transfer_chute');
  });
});

describe('surcharge slope and load-centroid release', () => {
  it('a slope reaching the surcharge angle is flagged CNV_SLOPE_SURCHARGE', () => {
    const doc = conv(mm(), { startSlopeDeg: 12, surchargeDeg: 10 });
    expect(data<{ findings: Array<{ code: string }> }>(doc, 'check_conveyor', {}).findings.map((finding) => finding.code)).toContain(
      'CNV_SLOPE_SURCHARGE',
    );
    const calm = conv(mm(), { startSlopeDeg: 5, surchargeDeg: 20 });
    expect(data<{ findings: Array<{ code: string }> }>(calm, 'check_conveyor', {}).findings.map((finding) => finding.code)).not.toContain(
      'CNV_SLOPE_SURCHARGE',
    );
  });

  it('the stream is released from the load centroid: its distance from the head pulley centre is R + belt + half the load depth', () => {
    const doc = conv(mm());
    const report = data<{ conveyors: Array<{ headPulley: { centre: number[]; diameterMm: number } }> }>(doc, 'check_conveyor', {})
      .conveyors[0];
    const trajectory = data<{ release: number[] }>(doc, 'conveyor_trajectory', { conveyor: 'CV-1' });
    const centre = report?.headPulley.centre as number[];
    const distance = Math.hypot(
      (trajectory.release[0] as number) - (centre[0] as number),
      (trajectory.release[1] as number) - (centre[1] as number),
      (trajectory.release[2] as number) - (centre[2] as number),
    );
    expect(distance).toBeCloseTo(loadCentroidRadiusMm(report?.headPulley.diameterMm as number, crossSection(1000, 35, 25)), 0);
    expect(distance).toBeGreaterThan((report?.headPulley.diameterMm as number) / 2 + 12);
  });
});
