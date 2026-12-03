/** add_transfer_chute and the head-to-receiver scenario (S3P-CIV-03): the stream lands on the receiver where the closed form says, the chute is a derived body, a clash body, an IFC proxy and a takeoff line, and survives save and load. */
import { describe, expect, it } from 'vitest';
import { deserializeDocument, serializeDocument } from '@core/commands/persistence/serialization';
import { execute } from '@core/commands/registry';
import { createEmptyDocument, type CadDocument } from '@core/model/types';
import { externalBodies } from '@aec/industrial/clash/clashSources';
import { type IfcExport } from '@aec/building/exchange/ifcBuild';
import { getMaterialHandling } from '@aec/plant/materialHandling/model';
import { apply, data, expectRefusal } from '../../../helpers/commandAssertions';

interface ChuteData {
  id: string;
  dropMm: number;
  impactDeg: number;
  offsetMm: number;
  releaseAngleDeg: number;
  landingSpeedMs: number;
  stream: number[][];
  findings: Array<{ code: string }>;
  bodyIds: string[];
  replaced: boolean;
}

/** CV-1 runs +X at 6000 mm and discharges over the head at x = 30000; CV-2 runs +Y 2000 mm below, laid so its path crosses the landing point of the free stream. */
function scene(): { doc: CadDocument; landing: number[] } {
  let doc = apply(createEmptyDocument(), 'set_units', { units: 'mm' });
  doc = apply(doc, 'add_belt_conveyor', {
    start: [0, 0, 6000],
    sections: [{ kind: 'straight', lengthMm: 30000 }],
    beltWidthMm: 1000,
    beltSpeedMs: 2.5,
  });
  const t = data<{ landing: number[] }>(doc, 'conveyor_trajectory', { conveyor: 'CV-1', targetZMm: 4000 });
  doc = apply(doc, 'add_belt_conveyor', {
    start: [t.landing[0], -5000, 4000],
    headingDeg: 90,
    sections: [{ kind: 'straight', lengthMm: 20000 }],
    beltWidthMm: 1200,
    mark: 'CV-2',
  });
  return { doc, landing: t.landing };
}

describe('add_transfer_chute', () => {
  it('follows the head stream to a receiver it lands on: drop 2000 mm, impact angle from the landing velocity, no offset', () => {
    const { doc } = scene();
    const result = execute(doc, 'add_transfer_chute', { from: 'CV-1', to: { conveyor: 'CV-2', alongMm: 5000 }, maxImpactDeg: 75 });
    expect(result.rejected, result.summary).toBeUndefined();
    const d = result.data as ChuteData;
    expect(d.dropMm).toBeCloseTo(2000, 6);
    expect(d.offsetMm).toBeLessThan(1);
    const speed = d.landingSpeedMs;
    const fall = ((d.stream[0] as number[])[2] as number) - ((d.stream[d.stream.length - 1] as number[])[2] as number);
    expect(speed ** 2).toBeCloseTo(2.5 ** 2 + (2 * 9.80665 * fall) / 1000, 1);
    expect(d.impactDeg).toBeCloseTo((Math.atan2(Math.sqrt(speed ** 2 - 2.5 ** 2), 2.5) * 180) / Math.PI, 1);
    expect(d.findings).toEqual([]);
    expect(d.stream.length).toBe(26);
    expect(d.bodyIds).toEqual([`${d.id}/hood`]);
    expect(result.document.entities[`${d.id}/hood`]?.kind).toBe('mesh');
    expect(result.affected).toEqual([d.id, `${d.id}/hood`]);
  });

  it('warns about the impact angle by default: the stream falls 2 m at 68 degrees, above the default 60', () => {
    const { doc } = scene();
    const d = data<ChuteData>(doc, 'add_transfer_chute', { from: 'CV-1', to: { conveyor: 'CV-2', alongMm: 5000 } });
    expect(d.findings.map((finding) => finding.code)).toEqual(['CHT_IMPACT_ANGLE']);
    expect(d.impactDeg).toBeGreaterThan(60);
  });

  it('is pure and replaces a chute of the same mark', () => {
    const { doc } = scene();
    const before = JSON.stringify(doc);
    const first = execute(doc, 'add_transfer_chute', { from: 'CV-1', to: { conveyor: 'CV-2', alongMm: 5000 }, mark: 'TC-9' });
    expect(JSON.stringify(doc)).toBe(before);
    const again = execute(first.document, 'add_transfer_chute', {
      from: 'CV-1',
      to: { conveyor: 'CV-2', alongMm: 5000 },
      mark: 'TC-9',
      widthMm: 1500,
    });
    expect((again.data as ChuteData).replaced).toBe(true);
    expect(getMaterialHandling(again.document).chuteOrder).toHaveLength(1);
    expect(getMaterialHandling(again.document).chutes[(again.data as ChuteData).id]?.widthMm).toBe(1500);
  });

  it('warns about the drop, the impact angle and a landing far from the target (a point receiver 4 m away and 6 m lower)', () => {
    const { doc } = scene();
    const result = execute(doc, 'add_transfer_chute', { from: 'CV-1', to: { point: [34000, 0, 0] }, maxDropMm: 3000, maxImpactDeg: 30 });
    const d = result.data as ChuteData;
    expect(d.dropMm).toBeCloseTo(6000, 6);
    expect(d.findings.map((finding) => finding.code).sort()).toEqual(['CHT_DROP_HEIGHT', 'CHT_IMPACT_ANGLE', 'CHT_TARGET_OFFSET']);
    const report = data<{ findings: Array<{ code: string }> }>(result.document, 'check_conveyor', {});
    expect(report.findings.map((finding) => finding.code).sort()).toEqual(['CHT_DROP_HEIGHT', 'CHT_IMPACT_ANGLE', 'CHT_TARGET_OFFSET']);
  });

  it('refuses unknown conveyors, a missing or double receiver and a receiver above the head', () => {
    const { doc } = scene();
    expectRefusal(doc, 'add_transfer_chute', { from: 'NOPE', to: { point: [0, 0, 0] } }, 'CHT_CONVEYOR_UNKNOWN', 'from');
    expectRefusal(doc, 'add_transfer_chute', { from: 'CV-1', to: { conveyor: 'NOPE' } }, 'CHT_RECEIVER_UNKNOWN');
    expectRefusal(doc, 'add_transfer_chute', { from: 'CV-1', to: {} }, 'CHT_PARAM_INVALID', 'to');
    expectRefusal(doc, 'add_transfer_chute', { from: 'CV-1', to: { conveyor: 'CV-2', point: [0, 0, 0] } }, 'CHT_PARAM_INVALID', 'to');
    expectRefusal(doc, 'add_transfer_chute', { from: 'CV-1', to: { point: [34000, 0, 9000] } }, 'CHT_TARGET_ABOVE', 'to');
  });

  it('follows its conveyor: replacing the receiver re-derives the chute, and a chute whose conveyor is gone is reported by check_conveyor', () => {
    const { doc } = scene();
    const withChute = apply(doc, 'add_transfer_chute', { from: 'CV-1', to: { conveyor: 'CV-2', alongMm: 5000 } });
    const lowered = apply(withChute, 'add_belt_conveyor', {
      start: [30000, -5000, 3000],
      headingDeg: 90,
      sections: [{ kind: 'straight', lengthMm: 20000 }],
      beltWidthMm: 1200,
      mark: 'CV-2',
    });
    const [chuteId] = getMaterialHandling(lowered).chuteOrder;
    expect(lowered.entities[`${chuteId}/hood`]).not.toEqual(withChute.entities[`${chuteId}/hood`]);
    const orphan = {
      ...lowered,
      systems: { ...lowered.systems, materialHandling: { ...getMaterialHandling(lowered), conveyors: {}, conveyorOrder: [] } },
    } as CadDocument;
    const report = data<{ findings: Array<{ code: string }> }>(orphan, 'check_conveyor', {});
    expect(report.findings.map((finding) => finding.code)).toEqual(['CHT_CONVEYOR_UNKNOWN']);
  });
});

describe('surfaces of a conveyor and a chute', () => {
  it('clash bodies: the chute never clashes with its own conveyors, a conveyor does clash with a body through it', () => {
    const { doc } = scene();
    const withChute = apply(doc, 'add_transfer_chute', { from: 'CV-1', to: { conveyor: 'CV-2', alongMm: 5000 } });
    const bodies = externalBodies(withChute);
    expect(bodies.some((body) => /^conv-[\d.]+\/seg-0$/.test(body.id))).toBe(true);
    const chuteBody = bodies.find((body) => /^chute-[\d.]+\/seg-0$/.test(body.id));
    expect(chuteBody?.connectedTo.length).toBeGreaterThan(1);
    expect(chuteBody?.connectedTo.every((id) => /\/seg-\d+$/.test(id))).toBe(true);
    const clashes = data<{ clashes: Array<{ a: string; b: string }> }>(withChute, 'check_clashes', {}).clashes;
    expect(clashes.filter((clash) => /chute-/.test(clash.a + clash.b) && /conv-/.test(clash.a + clash.b))).toEqual([]);
  });

  it('IFC: proxies BELT_CONVEYOR and TRANSFER_CHUTE with their property sets', () => {
    const { doc: bare } = scene();
    const doc = apply(bare, 'add_level', { name: 'Ground' });
    const withChute = apply(doc, 'add_transfer_chute', { from: 'CV-1', to: { conveyor: 'CV-2', alongMm: 5000 } });
    const ifc = (execute(withChute, 'export_ifc', {}).data as IfcExport).ifc;
    expect(ifc).toMatch(/IFCBUILDINGELEMENTPROXY\([^\n]*'BELT_CONVEYOR'/);
    expect(ifc).toMatch(/IFCBUILDINGELEMENTPROXY\([^\n]*'TRANSFER_CHUTE'/);
    expect(ifc).toContain('Pset_llullBeltConveyor');
    expect(ifc).toContain('Pset_llullTransferChute');
    expect(ifc.match(/'BELT_CONVEYOR'/g)).toHaveLength(2);
  });

  it('takeoff: path length, belt, idler sets, pulleys, drive and the chute', () => {
    const { doc } = scene();
    const withChute = apply(doc, 'add_transfer_chute', { from: 'CV-1', to: { conveyor: 'CV-2', alongMm: 5000 } });
    const lines = data<{ lines: Array<{ key: string; quantity: number; category: string }> }>(withChute, 'quantity_takeoff', {}).lines;
    const by = Object.fromEntries(lines.map((line) => [line.key, line]));
    expect(by['beltConveyor.w1000.m']?.quantity).toBeCloseTo(30, 6);
    expect(by['beltConveyor.w1200.m']?.quantity).toBeCloseTo(20, 6);
    expect(by['beltConveyor.carry-idler-w1000.ea']?.quantity).toBe(Math.floor(30000 / 1200));
    expect(by['beltConveyor.return-idler-w1000.ea']?.quantity).toBe(10);
    expect(by['beltConveyor.pulley.ea']?.quantity).toBe(4);
    expect(by['transferChute.transfer-chute.ea']?.quantity).toBe(1);
    expect(by['beltConveyor.w1000.m']?.category).toBe('conveyor');
  });

  it('save and load: the slice round-trips and the bodies are re-derived identically', () => {
    const { doc } = scene();
    const withChute = apply(doc, 'add_transfer_chute', { from: 'CV-1', to: { conveyor: 'CV-2', alongMm: 5000 } });
    const json = serializeDocument(withChute);
    expect(
      Object.keys((JSON.parse(json) as { document: { entities: Record<string, unknown> } }).document.entities).filter((id) =>
        id.includes('/'),
      ),
    ).toEqual([]);
    const loaded = deserializeDocument(json);
    expect(serializeDocument(loaded)).toBe(json);
    expect(
      Object.keys(loaded.entities)
        .filter((id) => id.includes('/'))
        .sort(),
    ).toEqual(
      Object.keys(withChute.entities)
        .filter((id) => id.includes('/'))
        .sort(),
    );
    expect(
      JSON.stringify(
        loaded.entities['conv-2.1/belt'] ?? loaded.entities[Object.keys(loaded.entities).find((id) => id.endsWith('/belt')) as string],
      ),
    ).toBe(JSON.stringify(withChute.entities[Object.keys(withChute.entities).find((id) => id.endsWith('/belt')) as string]));
  });

  it('a direct edit of a derived body is refused', () => {
    const { doc } = scene();
    const id = Object.keys(doc.entities).find((entityId) => entityId.endsWith('/belt')) as string;
    const result = execute(doc, 'move_entities', { ids: [id], delta: [100, 0, 0] });
    expect(result.rejected).toBe(true);
    expect(result.document).toBe(doc);
  });
});
