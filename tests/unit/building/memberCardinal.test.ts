/** Cardinal points 1-15 and mirror on steel members (S3P-STR-01): geometry, clash box, IFC, plan symbol, split, analysis export, load validation. */
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { createEmptyDocument, type CadDocument } from '@core/model/types';
import type { SteelMemberElement } from '@aec/building/types';
import { findProfile } from '@aec/steel/profiles';
import { cardinalLocal, cardinalProblem, memberCentre, mirrorOutline } from '@aec/steel/cardinal';
import { buildingErrors } from '@aec/building/validate';
import { memberFullBox } from '@aec/industrial/clash/clashBoxes';
import { supportLineOf } from '@aec/plant/structures/grating/gratingSupports';
import { industrialPrimitives } from '@aec/building/drawings/planIndustrial';
import { deserializeDocument, serializeDocument } from '@core/commands/persistence/serialization';
import { apply, data } from '../../helpers/commandAssertions';
import { expectNoOp, expectPure } from '../../helpers/expectNoOp';
import { steelMapped } from '../plant/interop/s3d/steelFixtures';

const mmDoc = (): CadDocument => apply(createEmptyDocument(), 'set_units', { units: 'mm' });

const memberOf = (doc: CadDocument, index = 0): SteelMemberElement => {
  const element = doc.building?.elements[doc.building.elementOrder[index] as string];
  if (element?.category !== 'member') throw new Error('not a member');
  return element;
};

const bounds = (doc: CadDocument, member: SteelMemberElement): { min: number[]; max: number[] } => {
  const mesh = (doc.entities[member.entityIds[0] as string] as unknown as { mesh: { positions: number[] } }).mesh.positions;
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let k = 0; k < mesh.length; k += 3)
    for (const axis of [0, 1, 2]) {
      min[axis] = Math.min(min[axis] as number, mesh[k + axis] as number);
      max[axis] = Math.max(max[axis] as number, mesh[k + axis] as number);
    }
  return { min, max };
};

const beam = (extra: Record<string, unknown> = {}, profile = 'IPE300'): CadDocument =>
  apply(mmDoc(), 'add_steel_member', { profile, start: [0, 0, 0], end: [6000, 0, 0], ...extra });

describe('cardinal point positions (Smart 3D numbering)', () => {
  const hea = findProfile('HEA300') as NonNullable<ReturnType<typeof findProfile>>;
  const upn = findProfile('UPN200') as NonNullable<ReturnType<typeof findProfile>>;

  it('1-9 are the nine points of the enclosing rectangle, 5 the centre', () => {
    const [x, y] = [hea.b / 2, hea.h / 2];
    const expected: Array<[number, number]> = [
      [-x, -y],
      [0, -y],
      [x, -y],
      [-x, 0],
      [0, 0],
      [x, 0],
      [-x, y],
      [0, y],
      [x, y],
    ];
    expected.forEach(([px, py], index) => expect(cardinalLocal(hea, index + 1, false)).toEqual([px === 0 ? 0 : px, py === 0 ? 0 : py]));
  });

  it('10-15 use the centroid; the centroid of a channel is off the web-flange rectangle centre and mirror reflects it', () => {
    const [cx, cy] = cardinalLocal(upn, 10, false);
    expect(cx).toBeLessThan(0);
    expect(cy).toBeCloseTo(0, 9);
    expect(cardinalLocal(upn, 10, true)).toEqual([-cx, cy]);
    expect(cardinalLocal(upn, 11, false)).toEqual([-upn.b / 2, cy]);
    expect(cardinalLocal(upn, 12, false)[0]).toBeCloseTo(cx, 9);
    expect(cardinalLocal(upn, 13, false)[0]).toBe(upn.b / 2);
    expect(cardinalLocal(upn, 14, false)[1]).toBe(upn.h / 2);
    expect(cardinalLocal(hea, 15, false)).toEqual([0, 0]);
    expect(cardinalLocal(hea, 10, true)[0]).toBeCloseTo(0, 12);
  });

  it('refuses 10-15 on built-up sections and 15 on channels, angles and cold-formed sections', () => {
    expect(cardinalProblem(findProfile('WI800x300x10x20') as NonNullable<ReturnType<typeof findProfile>>, 10)).toContain('built-up');
    expect(cardinalProblem(findProfile('CAN600x12') as NonNullable<ReturnType<typeof findProfile>>, 14)).toContain('built-up');
    expect(cardinalProblem(upn, 15)).toContain('shear centre');
    expect(cardinalProblem(upn, 10)).toBeNull();
    expect(cardinalProblem(hea, 15)).toBeNull();
  });

  it('mirrorOutline reflects x and keeps the ring winding', () => {
    const mirrored = mirrorOutline({
      outer: [
        [0, 0],
        [2, 0],
        [2, 1],
      ] as Array<[number, number]>,
      holes: [],
    });
    expect(mirrored.outer.map(([x, y]) => [x + 0, y])).toEqual([
      [-2, 1],
      [-2, 0],
      [0, 0],
    ]);
  });
});

describe('cardinal point on add_steel_member / update_steel_member', () => {
  it('top-centre (8) hangs the section below the axis, bottom-centre (2) stands it on the axis; 5 is the default', () => {
    const top = beam({ cardinalPoint: 8 });
    const member = memberOf(top);
    expect(member.cardinalPoint).toBe(8);
    expect(bounds(top, member).min[2]).toBeCloseTo(-300, 6);
    expect(bounds(top, member).max[2]).toBeCloseTo(0, 6);
    const bottom = beam({ cardinalPoint: 2 });
    expect(bounds(bottom, memberOf(bottom)).min[2]).toBeCloseTo(0, 6);
    expect(bounds(bottom, memberOf(bottom)).max[2]).toBeCloseTo(300, 6);
    const plain = beam();
    expect(memberOf(plain).cardinalPoint).toBeUndefined();
    expect(bounds(plain, memberOf(plain)).max[2]).toBeCloseTo(150, 6);
    expect(beam({ cardinalPoint: 5 }).building?.elements['member-1']).toEqual(memberOf(plain));
  });

  it('left-mid (4) of a channel puts the web face on the axis; mirror flips the channel to the other side of it', () => {
    const left = beam({ cardinalPoint: 4 }, 'UPN200');
    expect(bounds(left, memberOf(left)).min[1]).toBeCloseTo(0, 6);
    expect(bounds(left, memberOf(left)).max[1]).toBeCloseTo(75, 6);
    const mirrored = beam({ cardinalPoint: 4, mirror: true }, 'UPN200');
    expect(memberOf(mirrored).mirror).toBe(true);
    expect(bounds(mirrored, memberOf(mirrored)).min[1]).toBeCloseTo(-75, 6);
    expect(bounds(mirrored, memberOf(mirrored)).max[1]).toBeCloseTo(0, 6);
  });

  it('keeps volume (mass) unchanged by a cardinal point or a mirror', () => {
    const lines = (doc: CadDocument): number =>
      data<{ lines: Array<{ key: string; quantity: number }> }>(doc, 'quantity_takeoff', {}).lines.find((line) =>
        line.key.startsWith('member.UPN200.kg'),
      )?.quantity as number;
    expect(lines(beam({ cardinalPoint: 9, mirror: true }, 'UPN200'))).toBeCloseTo(lines(beam({}, 'UPN200')), 9);
  });

  it('a different cardinal point or mirror is not a duplicate; the identical placement is refused', () => {
    const first = beam({ cardinalPoint: 8 });
    const other = execute(first, 'add_steel_member', { profile: 'IPE300', start: [0, 0, 0], end: [6000, 0, 0], cardinalPoint: 2 });
    expect(other.affected.length).toBeGreaterThan(0);
    const twin = execute(first, 'add_steel_member', { profile: 'IPE300', start: [0, 0, 0], end: [6000, 0, 0], cardinalPoint: 8 });
    expectNoOp(twin, first);
    const mirrored = execute(first, 'add_steel_member', {
      profile: 'IPE300',
      start: [0, 0, 0],
      end: [6000, 0, 0],
      cardinalPoint: 8,
      mirror: true,
    });
    expect(mirrored.affected.length).toBeGreaterThan(0);
  });

  it('refuses cardinal points the section cannot take, and out-of-range values', () => {
    const doc = mmDoc();
    const built = execute(doc, 'add_steel_member', { profile: 'WI800x300x10x20', start: [0, 0, 0], end: [6000, 0, 0], cardinalPoint: 10 });
    expectNoOp(built, doc, 'not available for built-up');
    const shear = execute(doc, 'add_steel_member', { profile: 'UPN200', start: [0, 0, 0], end: [6000, 0, 0], cardinalPoint: 15 });
    expectNoOp(shear, doc, 'shear centre');
    for (const cardinalPoint of [0, 16, 2.5]) {
      const bad = execute(doc, 'add_steel_member', { profile: 'IPE300', start: [0, 0, 0], end: [6000, 0, 0], cardinalPoint });
      expectNoOp(bad, doc, 'invalid params');
    }
  });

  it('built-up and tapered sections take 1-9 (tapered per end section)', () => {
    const doc = beam({ cardinalPoint: 8 }, 'WIT600-900x300x10x20');
    const member = memberOf(doc);
    const centre = memberCentre(doc, member);
    expect(centre.start[2]).toBeCloseTo(-300, 6);
    expect(centre.end[2]).toBeCloseTo(-450, 6);
    // the section planes stay normal to the straight centre line, so the cardinal line is on the axis to second order (< 0.1 mm here)
    expect(bounds(doc, member).max[2]).toBeCloseTo(0, 0);
  });

  it('update_steel_member sets, changes and clears the cardinal point and mirror; the axis stays; no-op when unchanged', () => {
    const base = beam({}, 'UPN200');
    const id = memberOf(base).id;
    const moved = apply(base, 'update_steel_member', { memberId: id, cardinalPoint: 4, mirror: true });
    expect(memberOf(moved)).toMatchObject({ cardinalPoint: 4, mirror: true, start: [0, 0, 0], end: [6000, 0, 0] });
    expect(bounds(moved, memberOf(moved)).max[1]).toBeCloseTo(0, 6);
    const cleared = apply(moved, 'update_steel_member', { memberId: id, cardinalPoint: 5, mirror: false });
    expect(memberOf(cleared).cardinalPoint).toBeUndefined();
    expect(memberOf(cleared).mirror).toBeUndefined();
    expectNoOp(execute(moved, 'update_steel_member', { memberId: id, cardinalPoint: 4 }), moved, 'nothing changed');
    expectPure(base, () => execute(base, 'update_steel_member', { memberId: id, cardinalPoint: 7 }));
  });

  it('update_steel_member refuses a section / cardinal combination and an unknown member', () => {
    const base = beam({ cardinalPoint: 12 });
    const id = memberOf(base).id;
    expectNoOp(execute(base, 'update_steel_member', { memberId: id, profile: 'WI800x300x10x20' }), base, 'not available for built-up');
    expectNoOp(execute(base, 'update_steel_member', { memberId: 'member-9', cardinalPoint: 3 }), base, "no member 'member-9'");
  });

  it('keepTopOfSteel keeps the top of steel for the cardinal point in force', () => {
    const doc = beam({ cardinalPoint: 2 });
    const id = memberOf(doc).id;
    const bigger = apply(doc, 'update_steel_member', { memberId: id, profile: 'IPE400', keepTopOfSteel: true });
    expect(bounds(bigger, memberOf(bigger)).max[2]).toBeCloseTo(300, 6);
    const centred = beam({});
    const biggerCentred = apply(centred, 'update_steel_member', {
      memberId: memberOf(centred).id,
      profile: 'IPE400',
      keepTopOfSteel: true,
    });
    expect(bounds(biggerCentred, memberOf(biggerCentred)).max[2]).toBeCloseTo(150, 6);
    const flipped = apply(beam({ cardinalPoint: 8, roll: Math.PI }), 'update_steel_member', {
      memberId: 'member-1',
      profile: 'IPE400',
      keepTopOfSteel: true,
    });
    expect(bounds(flipped, memberOf(flipped)).max[2]).toBeCloseTo(300, 6);
  });

  it('the summary names the cardinal point and mirror', () => {
    const result = execute(mmDoc(), 'add_steel_member', {
      profile: 'UPN200',
      start: [0, 0, 0],
      end: [6000, 0, 0],
      cardinalPoint: 3,
      mirror: true,
    });
    expect(result.summary).toContain('cardinal point 3, mirrored');
    expectPure(mmDoc(), () =>
      execute(mmDoc(), 'add_steel_member', { profile: 'UPN200', start: [0, 0, 0], end: [6000, 0, 0], cardinalPoint: 3 }),
    );
  });
});

describe('cardinal point in clash bodies, plan symbols, IFC, split and the analysis export', () => {
  it('the clash box is centred on the section centre line, not the axis', () => {
    const doc = beam({ cardinalPoint: 8 });
    const box = memberFullBox(doc, doc.building as NonNullable<typeof doc.building>, memberOf(doc));
    expect(box?.center[2]).toBeCloseTo(-150, 6);
    expect(box?.half[1]).toBeCloseTo(150, 6);
  });

  it('a column cut symbol in plan is drawn around the centre line', () => {
    let doc = mmDoc();
    doc = apply(doc, 'add_steel_member', { profile: 'HEA300', role: 'column', start: [0, 0, 0], end: [0, 0, 3000], cardinalPoint: 1 });
    const polygon = industrialPrimitives(doc, memberOf(doc), 1000).find(
      (primitive) => primitive.type === 'polygon' && primitive.style === 'cut',
    );
    const points = (polygon as unknown as { points: Array<[number, number]> }).points;
    const centre = [0, 1].map((axis) => points.reduce((sum, point) => sum + (point[axis] as number), 0) / points.length);
    expect(centre[0]).toBeCloseTo(145, 6);
    expect(centre[1]).toBeCloseTo(-150, 6);
  });

  it('IFC places the body at the centre line, mirrors the profile and records the cardinal axis', () => {
    const doc = beam({ cardinalPoint: 8, mirror: true }, 'UPN200');
    const { ifc } = data<{ ifc: string }>(doc, 'export_ifc', {});
    expect(ifc).toContain('IFCMIRROREDPROFILEDEF(.AREA.,$,');
    expect(ifc).toContain('Pset_llullMemberPlacement');
    expect(ifc).toContain('IFCINTEGER(8)');
    expect(ifc).toContain("IFCTEXT('0 0 0')");
    expect(ifc).toMatch(/IFCCARTESIANPOINT\(\(0\.,0\.,-100\.\)\)/);
    const plain = data<{ ifc: string }>(beam({}, 'UPN200'), 'export_ifc', {}).ifc;
    expect(plain).not.toContain('IFCMIRROREDPROFILEDEF');
    expect(plain).not.toContain('Pset_llullMemberPlacement');
  });

  it('split pieces keep the cardinal point and mirror', () => {
    const doc = beam({ cardinalPoint: 8, mirror: true }, 'UPN200');
    const split = apply(doc, 'split_member', { memberId: memberOf(doc).id, at: [2000] });
    expect(memberOf(split, 1)).toMatchObject({ cardinalPoint: 8, mirror: true });
  });

  it('export_analysis_model keeps nodes on the axis and writes the OFFSET rigid link to the centroid line', () => {
    const doc = beam({ cardinalPoint: 8 }, 'HEA300');
    const out = data<{ text: string; warnings: string[]; nodes: Array<{ point: number[] }> }>(doc, 'export_analysis_model', {});
    expect(out.nodes.map((node) => node.point)).toEqual([
      [0, 0, 0],
      [6000, 0, 0],
    ]);
    expect(out.text).toContain('OFFSET member-1 0 0 -145 0 0 -145');
    expect(out.warnings.join(' ')).toContain('cardinal point other than 5');
    const centred = data<{ text: string }>(beam({}, 'HEA300'), 'export_analysis_model', {});
    expect(centred.text).not.toContain('OFFSET');
  });

  it('export_cis2 writes the member cardinal point (steel route fixture: six members, one with cardinal point 8)', () => {
    const frame = steelMapped();
    const beamId = (frame.building?.elementOrder ?? []).find(
      (id) => frame.building?.elements[id]?.category === 'member' && id.endsWith('5'),
    ) as string;
    const doc = apply(frame, 'update_steel_member', { memberId: beamId, cardinalPoint: 8 });
    const out = data<{ step: string; cardinalPoint: number; cardinalPoints: Record<string, number> }>(doc, 'export_cis2', {});
    expect(out.cardinalPoints).toEqual({ '5': 5, '8': 1 });
    expect(out.cardinalPoint).toBe(5);
    expect(out.step).toContain(',8,');
    expect(data<{ cardinalPoints: Record<string, number> }>(frame, 'export_cis2', {}).cardinalPoints).toEqual({ '5': 6 });
  });
});

describe('cardinal point in grating supports and grid beams', () => {
  it('the support line of a member has its top of steel at the cardinal-point-aware height', () => {
    const doc = beam({ cardinalPoint: 8 });
    const line = supportLineOf(doc, doc.building as NonNullable<typeof doc.building>, memberOf(doc), [1, 0]);
    expect(line?.topMm).toBeCloseTo(0, 6);
    const plain = beam({});
    expect(supportLineOf(plain, plain.building as NonNullable<typeof plain.building>, memberOf(plain), [1, 0])?.topMm).toBeCloseTo(150, 6);
  });
});

describe('load validation of cardinal point and mirror', () => {
  const valid = JSON.parse(JSON.stringify(beam({ cardinalPoint: 8, mirror: true }, 'UPN200').building)) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
  const mutate = (edit: (element: Record<string, unknown>) => void): unknown => {
    const copy = JSON.parse(JSON.stringify(valid)) as { elements: Record<string, Record<string, unknown>> };
    edit(copy.elements['member-1'] as Record<string, unknown>);
    return copy;
  };
  it('accepts a valid placement and rejects the same bounds the command refuses', () => {
    expect(buildingErrors(valid)).toEqual([]);
    expect(buildingErrors(mutate((member) => (member['cardinalPoint'] = 16))).join()).toMatch(/cardinalPoint must be an integer 1 to 15/);
    expect(buildingErrors(mutate((member) => (member['cardinalPoint'] = 2.5))).join()).toMatch(/cardinalPoint/);
    expect(buildingErrors(mutate((member) => (member['cardinalPoint'] = 15))).join()).toMatch(/shear centre/);
    expect(buildingErrors(mutate((member) => (member['profile'] = 'WI800x300x10x20'))).join()).toBeDefined();
    expect(buildingErrors(mutate((member) => ((member['profile'] = 'WI800x300x10x20'), (member['cardinalPoint'] = 11)))).join()).toMatch(
      /built-up/,
    );
    expect(buildingErrors(mutate((member) => (member['mirror'] = 'yes'))).join()).toMatch(/mirror must be true or false/);
  });
});

describe('save and load', () => {
  it('cardinal point and mirror survive a round trip and the derived body equals the re-derived one', () => {
    const doc = beam({ cardinalPoint: 4, mirror: true }, 'UPN200');
    const loaded = deserializeDocument(serializeDocument(doc));
    expect(memberOf(loaded)).toEqual(memberOf(doc));
    expect(bounds(loaded, memberOf(loaded))).toEqual(bounds(doc, memberOf(doc)));
  });
});

describe('Smart 3D IFC bounds of mirrored members', () => {
  it('the whole-model box is still computed (IFCMIRROREDPROFILEDEF is read through its parent profile) and equals the unmirrored box', () => {
    const base = steelMapped();
    const box = (mirror: boolean): unknown => {
      const doc = apply(base, 'add_steel_member', {
        profile: 'UPN200',
        start: [0, 50000, 4000],
        end: [6000, 50000, 4000],
        mirror,
        cardinalPoint: 2,
      });
      return (
        execute(doc, 'export_ifc', { profile: 's3d', force: true, forceReason: 'bounds test' }).data as { s3d?: { bboxModelM?: unknown } }
      ).s3d?.bboxModelM;
    };
    expect(box(true)).not.toBeNull();
    expect(box(true)).toEqual(box(false));
  });
});
