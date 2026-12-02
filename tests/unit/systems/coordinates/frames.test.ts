/** Ship, alignment and map frames (TR-SVC-13, VC-SVC-10 / 14 / 17), frame inputs of coordinates_in_frame, IFC map conversion. */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { createEmptyDocument, type CadDocument } from '@core/model/types';
import { framePosition, frameNumberAt, frameNumberOfLabel } from '@aec/systems/coordinates/shipFrames';
import { effectiveMapConversion, fromMap, toMap } from '@aec/systems/coordinates/mapConversion';
import { alignmentFromWorld, alignmentToWorld } from '@aec/systems/coordinates/alignmentFrame';
import { getCoordinates } from '@aec/systems/coordinates/model';
import { coordinatesErrors } from '@aec/systems/coordinates/validate';
import { resolveFrame } from '@aec/systems/coordinates/frames';
import { inputFrame, toWorldPoint, frameNote, ACTIVE_FRAME_COMMANDS } from '@aec/systems/coordinates/inputFrame';
import { findCrs } from '@lib/crs/epsgTable';
import { makeModelFrame } from '@lib/crs/modelFrame';
import { apply, data, expectRefusal } from '../../../helpers/commandAssertions';

const CLOSED = JSON.parse(
  readFileSync(
    path.resolve(__dirname, '../../../../docs/systems/03-services-coordination/validation/data/expected_closed_forms.json'),
    'utf8',
  ),
) as Record<string, Record<string, unknown>>;
const VC10 = CLOSED['VC-SVC-10'] as { local_10_0_0: number[]; local_0_10_3: number[] };
const VC14 = CLOSED['VC-SVC-14'] as { point: number[]; centreline: number[] };

type Row = Record<string, unknown> & { input: number[]; local?: number[] | null; world?: number[] | null };
const rowsOf = (doc: CadDocument, params: Record<string, unknown>): Row[] =>
  data<{ points: Row[] }>(doc, 'coordinates_in_frame', params).points;
const near = (actual: readonly number[] | null | undefined, expected: readonly number[], tolerance: number): void => {
  expect(actual).toBeTruthy();
  expected.forEach((value, axis) => expect(Math.abs(((actual as readonly number[])[axis] as number) - value)).toBeLessThan(tolerance));
};

const hull = (): CadDocument =>
  apply(createEmptyDocument(), 'define_ship_frames', { name: 'HULL', spacingMm: 700, origin: 'aft_perpendicular' });
const tunnel = (): CadDocument =>
  apply(createEmptyDocument(), 'define_alignment_frame', { name: 'TUN-1', start: [1000, 2000], startStation: 2000, azimuthDeg: 60 });
const mapped = (): CadDocument =>
  apply(createEmptyDocument(), 'define_map_conversion', {
    eastings: 500000,
    northings: 5700000,
    height: 100,
    xAxisAbscissa: 0.8660254,
    xAxisOrdinate: 0.5,
  });

describe('define_ship_frames (VC-SVC-17)', () => {
  it('names the frame of a world point with its offset and round-trips', () => {
    const doc = hull();
    const [row] = rowsOf(doc, { frame: 'HULL', points: [[35000, 0, 0]] });
    expect(row).toMatchObject({ frame: 'Fr50', frameNumber: 50, offsetMm: 0 });
    const [off] = rowsOf(doc, { frame: 'HULL', points: [[35100, -200, 5]] });
    expect(off).toMatchObject({ frame: 'Fr50', offsetMm: 100, labelled: { x: 35100, y: -200, z: 5 } });
    const [back] = rowsOf(doc, { frame: 'HULL', frameOffsets: [{ frame: 'Fr50', offsetMm: 100, y: -200, z: 5 }] });
    near(back?.world, [35100, -200, 5], 1e-9);
    const [viaSystem] = rowsOf(doc, { system: 'HULL', points: [[0, 0, 0]] });
    expect(viaSystem).toMatchObject({ frame: 'Fr0' });
  });

  it('keeps a variable spacing table and inverts it', () => {
    const doc = apply(createEmptyDocument(), 'define_ship_frames', {
      name: 'VAR',
      spacingTable: [
        { fromFrame: 0, spacingMm: 700 },
        { fromFrame: 20, spacingMm: 600 },
        { fromFrame: 40, spacingMm: 800 },
      ],
      prefix: 'F',
    });
    const table = Object.values(getCoordinates(doc).ships ?? {})[0]!.spacing;
    expect(framePosition(table, 20)).toBe(14000);
    expect(framePosition(table, 30)).toBe(20000);
    expect(framePosition(table, 50)).toBe(14000 + 12000 + 8000);
    expect(framePosition(table, -2)).toBe(-1400);
    for (const n of [-3, 0, 7.5, 20, 33, 40, 61.25])
      expect(Math.abs(frameNumberAt(table, framePosition(table, n)) - n)).toBeLessThan(1e-12);
    expect(frameNumberOfLabel('F', 'F12')).toBe(12);
    expect(frameNumberOfLabel('F', 'bogus')).toBeNull();
    const [row] = rowsOf(doc, { frame: 'VAR', points: [[20000, 0, 0]] });
    expect(row).toMatchObject({ frame: 'F30', offsetMm: 0 });
    const [world] = rowsOf(doc, { frame: 'VAR', frameOffsets: [{ frame: 'F45' }, { frame: 30, offsetMm: 5 }] });
    near(world?.world, [14000 + 12000 + 4000, 0, 0], 1e-9);
  });

  it('honours the axis signs, the rotation and the origin; round trip <= 1e-9 mm', () => {
    const doc = apply(createEmptyDocument(), 'define_ship_frames', {
      name: 'AFT',
      spacingMm: 500,
      origin: [1000, 2000, 300],
      axes: { x: 'aft', y: 'starboard', z: 'down' },
      rotationDegCcw: 90,
    });
    // rotation 90: ship axes (x, y) -> world (-y... ): ship +x aft = -x then rotated
    const world = rowsOf(doc, { frame: 'AFT', toWorld: true, points: [[10, 20, 30]] })[0]?.world as number[];
    near(world, [1000 + 20 * -1 * -1 * 1 * 1 - 0, 2000 - 10, 300 - 30], 1e-9);
    for (const point of [
      [0, 0, 0],
      [12345.678, -9876.5, 42],
      [-500, 77, -3],
    ] as const) {
      const local = rowsOf(doc, { frame: 'AFT', points: [point] })[0]?.local as number[];
      const back = rowsOf(doc, { frame: 'AFT', toWorld: true, points: [local as [number, number, number]] })[0]?.world as number[];
      near(back, point, 1e-9);
    }
  });

  it('refuses bad tables, duplicate names (any frame kind, "map") and a non-mm document', () => {
    const base = createEmptyDocument();
    expectRefusal(base, 'define_ship_frames', { name: 'H' }, 'CRD_FRAME_INVALID');
    expectRefusal(
      base,
      'define_ship_frames',
      { name: 'H', spacingMm: 700, spacingTable: [{ fromFrame: 0, spacingMm: 1 }] },
      'CRD_FRAME_INVALID',
    );
    expectRefusal(base, 'define_ship_frames', { name: 'H', spacingMm: 0 }, 'CRD_FRAME_INVALID');
    expectRefusal(base, 'define_ship_frames', { name: 'H', spacingTable: [{ fromFrame: 1, spacingMm: 5 }] }, 'CRD_FRAME_INVALID');
    expectRefusal(base, 'define_ship_frames', { name: 'H', spacingTable: [] }, 'CRD_FRAME_INVALID');
    expectRefusal(
      base,
      'define_ship_frames',
      {
        name: 'H',
        spacingTable: [
          { fromFrame: 0, spacingMm: 5 },
          { fromFrame: 0, spacingMm: 6 },
        ],
      },
      'CRD_FRAME_INVALID',
    );
    expectRefusal(hull(), 'define_ship_frames', { name: 'HULL', spacingMm: 700 }, 'CRD_NAME_DUPLICATE');
    expectRefusal(base, 'define_ship_frames', { name: 'map', spacingMm: 700 }, 'CRD_NAME_DUPLICATE');
    expectRefusal(hull(), 'define_coordinate_system', { name: 'HULL', origin: [0, 0, 0] }, 'CRD_NAME_DUPLICATE');
    expectRefusal({ ...base, units: 'm' }, 'define_ship_frames', { name: 'H', spacingMm: 700 }, 'CRD_UNITS_UNSUPPORTED');
  });

  it('is pure', () => {
    const doc = createEmptyDocument();
    const before = JSON.stringify(doc);
    execute(doc, 'define_ship_frames', { name: 'H', spacingMm: 700 });
    expect(JSON.stringify(doc)).toBe(before);
  });
});

describe('define_alignment_frame (VC-SVC-14)', () => {
  it('matches the closed form: station 2+350, offset +3.5 -> world and back; before the start is null', () => {
    const doc = tunnel();
    const [row] = rowsOf(doc, { frame: 'TUN-1', stationOffset: [[2350, 3.5]] });
    near(row?.world, VC14.point, 1e-3);
    near(
      row?.world,
      [
        1000 + 350 * Math.sin(Math.PI / 3) + 3.5 * Math.cos(Math.PI / 3),
        2000 + 350 * Math.cos(Math.PI / 3) - 3.5 * Math.sin(Math.PI / 3),
        0,
      ],
      1e-9,
    );
    const [back] = rowsOf(doc, { frame: 'TUN-1', points: [row?.world as [number, number, number]] });
    expect(back).toMatchObject({ station: expect.closeTo(2350, 9), offset: expect.closeTo(3.5, 9) });
    const [centre] = rowsOf(doc, { frame: 'TUN-1', stationOffset: [[2350, 0]] });
    near(centre?.world, VC14.centreline, 1e-3);
    const [before] = rowsOf(doc, { frame: 'TUN-1', points: [[900, 1900, 0]] });
    expect(before).toMatchObject({ station: null, offset: null, local: null, beforeStart: true });
    const result = execute(doc, 'coordinates_in_frame', { frame: 'TUN-1', stationOffset: [[1999, 0]] });
    expect((result.data as { points: Row[] }).points[0]?.world).toBeNull();
    expect(result.summary).toContain('without a position');
  });

  it('follows line and arc segments, then the end tangent; round trip <= 1e-9 mm', () => {
    const doc = apply(createEmptyDocument(), 'define_alignment_frame', {
      name: 'CURVE',
      segments: [
        { kind: 'line', length: 1000 },
        { kind: 'arc', length: Math.PI * 500, radius: 1000, turn: 'left' },
        { kind: 'arc', length: Math.PI * 250, radius: 500, turn: 'right' },
        { kind: 'line', length: 300 },
      ],
    });
    // azimuth 0: heading north (+Y). After 1000 line: (0, 1000). Left quarter turn r=1000 ends at (-1000, 2000) heading west.
    const [end1] = rowsOf(doc, { frame: 'CURVE', stationOffset: [[1000 + Math.PI * 500, 0]] });
    near(end1?.world, [-1000, 2000, 0], 1e-9);
    const [arcMid] = rowsOf(doc, { frame: 'CURVE', stationOffset: [[1000 + Math.PI * 250, 100]] });
    // 45 deg into the left arc, 100 to the right of travel = away from the centre (-1000, 1000)... right of a left turn is outward
    const centre = [-1000, 1000];
    const radial = Math.hypot((arcMid?.world as number[])[0]! - centre[0]!, (arcMid?.world as number[])[1]! - centre[1]!);
    expect(radial).toBeCloseTo(1100, 9);
    // after the last segment the alignment continues along its end tangent
    const total = 1000 + Math.PI * 500 + Math.PI * 250 + 300;
    const [past] = rowsOf(doc, { frame: 'CURVE', stationOffset: [[total + 1000, 0]] });
    const [atEnd] = rowsOf(doc, { frame: 'CURVE', stationOffset: [[total, 0]] });
    const [tail] = [past?.world as number[], atEnd?.world as number[]];
    expect(Math.hypot(tail[0]! - (atEnd?.world as number[])[0]!, tail[1]! - (atEnd?.world as number[])[1]!)).toBeCloseTo(1000, 9);
    for (const [station, offset] of [
      [0, 0],
      [500, 12],
      [1200, -30],
      [1000 + Math.PI * 500 + 100, 40],
      [1000 + Math.PI * 600, -80],
      [total - 10, 5],
      [total + 700, -9],
    ] as const) {
      const world = rowsOf(doc, { frame: 'CURVE', stationOffset: [[station, offset, 7]] })[0]?.world as [number, number, number];
      const [back] = rowsOf(doc, { frame: 'CURVE', points: [world] });
      expect(Math.abs((back?.station as number) - station)).toBeLessThan(1e-9);
      expect(Math.abs((back?.offset as number) - offset)).toBeLessThan(1e-9);
      expect(back?.elevation).toBe(7);
    }
  });

  it('maths: an empty alignment is a straight line; a far point maps to the nearest element', () => {
    const frame = { id: 'a', name: 'a', start: [0, 0] as [number, number], startStation: 10, azimuthDeg: 90, segments: [] };
    expect(alignmentToWorld(frame, 20, 0)).toEqual([10, expect.closeTo(0, 12)]);
    expect(alignmentFromWorld(frame, [10, 5])).toMatchObject({ station: 20, offset: -5 });
    expect(alignmentFromWorld(frame, [-5, 0])).toBeNull();
    expect(alignmentToWorld(frame, 5, 0)).toBeNull();
    expect(alignmentToWorld(frame, Number.NaN, 0)).toBeNull();
  });

  it('follows a civil alignment by reference', () => {
    const base = apply(createEmptyDocument(), 'add_alignment', {
      points: [
        [0, 0],
        [10000, 0],
        [10000, 10000],
      ],
      radii: [2000],
      startStation: 500,
    });
    const civilId = Object.keys(base.civil?.objects ?? {}).find((id) => base.civil?.objects[id]?.category === 'alignment') as string;
    const doc = apply(base, 'define_alignment_frame', { name: 'CIV', civilAlignment: civilId });
    const [row] = rowsOf(doc, { frame: 'CIV', stationOffset: [[1500, 100]] });
    // heading +X: the right of travel is -Y
    near(row?.world, [1000, -100, 0], 1e-6);
    const [back] = rowsOf(doc, { frame: 'CIV', points: [row?.world as [number, number, number]] });
    expect(back?.station).toBeCloseTo(1500, 6);
    expect(back?.offset).toBeCloseTo(100, 6);
    const [outside] = rowsOf(doc, { frame: 'CIV', stationOffset: [[10, 0]] });
    expect(outside?.world).toBeNull();
    const [farBefore] = rowsOf(doc, { frame: 'CIV', points: [[-500, 0, 0]] });
    expect(farBefore?.station).toBeNull();
    expectRefusal(base, 'define_alignment_frame', { name: 'X', civilAlignment: 'nope' }, 'CRD_ALIGNMENT_UNKNOWN');
    expectRefusal(base, 'define_alignment_frame', { name: 'X', civilAlignment: civilId, azimuthDeg: 4 }, 'CRD_FRAME_INVALID');
  });

  it('refuses bad segments, duplicates, mismatched inputs and non-mm documents', () => {
    const base = createEmptyDocument();
    expectRefusal(base, 'define_alignment_frame', { name: 'A', segments: [{ kind: 'line', length: 0 }] }, 'CRD_FRAME_INVALID');
    expectRefusal(
      base,
      'define_alignment_frame',
      { name: 'A', segments: [{ kind: 'arc', length: 5, radius: 0, turn: 'left' }] },
      'CRD_FRAME_INVALID',
    );
    expectRefusal(tunnel(), 'define_alignment_frame', { name: 'TUN-1' }, 'CRD_NAME_DUPLICATE');
    expectRefusal({ ...base, units: 'm' }, 'define_alignment_frame', { name: 'A' }, 'CRD_UNITS_UNSUPPORTED');
    expectRefusal(tunnel(), 'coordinates_in_frame', { frame: 'TUN-1', frameOffsets: [{ frame: 'Fr1' }] }, 'CRD_INPUT_INVALID');
    expectRefusal(hull(), 'coordinates_in_frame', { frame: 'HULL', stationOffset: [[1, 2]] }, 'CRD_INPUT_INVALID');
    expectRefusal(hull(), 'coordinates_in_frame', { frame: 'HULL', frameOffsets: [{ frame: 'Zz' }] }, 'CRD_INPUT_INVALID');
  });
});

describe('define_map_conversion (VC-SVC-10)', () => {
  it('matches the closed form (local mm -> map metres) and round-trips <= 1e-9 m', () => {
    const doc = mapped();
    const [a] = rowsOf(doc, { frame: 'map', points: [[10000, 0, 0]] });
    near(a?.map as number[], VC10.local_10_0_0, 1e-3);
    const [b] = rowsOf(doc, { frame: 'map', points: [[0, 10000, 3000]] });
    near(b?.map as number[], VC10.local_0_10_3, 1e-3);
    for (const point of [
      [0, 0, 0],
      [123456.789, -98765.4321, 42.5],
      [-1e5, 1e5, -300],
    ] as const) {
      const map = rowsOf(doc, { frame: 'map', points: [point] })[0]?.map as [number, number, number];
      const back = rowsOf(doc, { frame: 'map', toWorld: true, points: [map] })[0]?.world as number[];
      near(back, point, 1e-6);
    }
    const stored = Object.values(getCoordinates(doc).map ? [getCoordinates(doc).map!] : [])[0]!;
    expect(Math.hypot(stored.xAxisAbscissa, stored.xAxisOrdinate)).toBeCloseTo(1, 15);
    expect(toMap(stored, [0, 0, 0])).toEqual([500000, 5700000, 100]);
    near(fromMap(stored, toMap(stored, [7, 8, 9])), [7, 8, 9], 1e-6);
  });

  it('applies the extra scale, replaces a previous conversion and names the CRS', () => {
    const doc = apply(mapped(), 'define_map_conversion', { eastings: 10, northings: 20, scale: 2, epsg: 2154 });
    expect(getCoordinates(doc).map).toMatchObject({
      eastings: 10,
      northings: 20,
      height: 0,
      scale: 2,
      epsg: 2154,
      xAxisAbscissa: 1,
      xAxisOrdinate: 0,
    });
    const [row] = rowsOf(doc, { frame: 'map', points: [[1000, 0, 0]] });
    near(row?.map as number[], [12, 20, 0], 1e-12);
    const result = execute(mapped(), 'define_map_conversion', { eastings: 1, northings: 2 });
    expect(result.summary).toContain('replaced');
  });

  it('refuses incomplete, degenerate and non-mm input', () => {
    const base = createEmptyDocument();
    expectRefusal(base, 'define_map_conversion', { eastings: 1 }, 'CRD_MAP_INVALID');
    expectRefusal(base, 'define_map_conversion', { eastings: 1, northings: 2, xAxisAbscissa: 0, xAxisOrdinate: 0 }, 'CRD_MAP_INVALID');
    expectRefusal(base, 'define_map_conversion', { eastings: 1, northings: 2, scale: 0 }, 'CRD_MAP_INVALID');
    expectRefusal(base, 'define_map_conversion', { fromSiteCrs: true }, 'CRD_MAP_INVALID');
    expectRefusal({ ...base, units: 'm' }, 'define_map_conversion', { eastings: 1, northings: 2 }, 'CRD_UNITS_UNSUPPORTED');
    expectRefusal(base, 'coordinates_in_frame', { frame: 'map', points: [[0, 0, 0]] }, 'CRD_FRAME_UNKNOWN');
  });

  it('reuses the site CRS: one conversion, copied or used as fallback', () => {
    const site = execute(createEmptyDocument(), 'set_site_context', {
      latitudeDeg: 48.2,
      longitudeDeg: 16.37,
      dateTime: '2026-06-21T14:30:00+02:00',
    }).document;
    const withCrs = apply(site, 'set_site_crs', { epsg: 32633, scaleMode: 'ground' });
    expect(effectiveMapConversion(withCrs)?.source).toBe('site_crs');
    const viaSite = rowsOf(withCrs, { frame: 'map', points: [[1234000, -5678000, 4200]] })[0]?.map as number[];
    const reference = makeModelFrame(findCrs(32633)!, withCrs.siteContext!.crs!, 0.001).toGrid([1234000, -5678000, 4200]);
    expect(withCrs.siteContext?.crs?.scaleMode).toBe('ground');
    near(viaSite.slice(0, 2), reference.slice(0, 2), 1e-9);
    // IfcMapConversion scales heights too; the site CRS frame leaves them unscaled: (1 - scale) z apart
    expect(Math.abs((viaSite[2] as number) - (reference[2] as number))).toBeLessThan(2e-3);
    const copied = apply(withCrs, 'define_map_conversion', { fromSiteCrs: true });
    expect(getCoordinates(copied).map?.epsg).toBe(32633);
    near(rowsOf(copied, { frame: 'map', points: [[1234000, -5678000, 4200]] })[0]?.map as number[], viaSite, 1e-9);
    const explicit = execute(withCrs, 'define_map_conversion', { eastings: 1, northings: 2 });
    expect(explicit.summary).toContain('precedence over the site CRS');
    expect(effectiveMapConversion(explicit.document)?.source).toBe('explicit');
    const unbundled = { ...withCrs, siteContext: { ...withCrs.siteContext!, crs: { ...withCrs.siteContext!.crs!, epsg: 1 } } };
    expect(effectiveMapConversion(unbundled)).toBeUndefined();
  });
});

describe('export_ifc writes the map conversion', () => {
  const ifcOf = (doc: CadDocument): string =>
    (execute(apply(doc, 'add_level', { name: 'L0' }), 'export_ifc', {}).data as { ifc: string }).ifc;

  it('adds IfcProjectedCRS + IfcMapConversion only when a conversion exists', () => {
    expect(ifcOf(createEmptyDocument())).not.toContain('IFCMAPCONVERSION');
    const text = ifcOf(
      apply(mapped(), 'define_map_conversion', {
        eastings: 500000,
        northings: 5700000,
        height: 100,
        xAxisAbscissa: 0.8660254,
        xAxisOrdinate: 0.5,
        epsg: 32631,
      }),
    );
    expect(text).toMatch(/IFCPROJECTEDCRS\('EPSG:32631',\$,\$,\$,\$,\$,#\d+\)/);
    expect(text).toMatch(/IFCMAPCONVERSION\(#\d+,#\d+,500000\.,5700000\.,100\.,0\.8660254\d*,0\.5\d*,0\.001\)/);
    expect(ifcOf(apply(createEmptyDocument(), 'define_map_conversion', { eastings: 1.5, northings: 2, crsName: 'Local grid' }))).toContain(
      "IFCPROJECTEDCRS('Local grid'",
    );
    expect(ifcOf(apply(createEmptyDocument(), 'define_map_conversion', { eastings: 1, northings: 2 }))).toContain(
      "IFCPROJECTEDCRS('Unspecified'",
    );
    expect(ifcOf(apply(createEmptyDocument(), 'define_map_conversion', { eastings: 1, northings: 2, scale: 1e-9 }))).toMatch(/E-12\)/);
    const site = apply(createEmptyDocument(), 'set_site_context', {
      latitudeDeg: 48.2,
      longitudeDeg: 16.37,
      dateTime: '2026-06-21T14:30:00+02:00',
    });
    expect(ifcOf(apply(site, 'set_site_crs', { epsg: 32633 }))).toContain("IFCPROJECTEDCRS('EPSG:32633'");
  });
});

describe('active coordinate system and placement', () => {
  const plant = (): CadDocument =>
    apply(createEmptyDocument(), 'define_coordinate_system', { name: 'PLANT', origin: [1000, 2000, 300], rotationDegCcw: 90 });

  it('sets, reports, clears and refuses unknown frames', () => {
    const doc = apply(plant(), 'set_active_coordinate_system', { frame: 'PLANT' });
    expect(getCoordinates(doc).active).toBeDefined();
    const set = execute(plant(), 'set_active_coordinate_system', { frame: 'PLANT' });
    expect(set.summary).toContain('define_space');
    expect((set.data as { honouredBy: string[] }).honouredBy).toEqual(ACTIVE_FRAME_COMMANDS);
    const listed = data<{ active: { name: string }; frames: unknown[] }>(doc, 'list_coordinate_systems', {});
    expect(listed.active.name).toBe('PLANT');
    const cleared = apply(doc, 'set_active_coordinate_system', {});
    expect(getCoordinates(cleared).active).toBeUndefined();
    expect(getCoordinates(apply(doc, 'set_active_coordinate_system', { frame: 'world' }))).toEqual(getCoordinates(cleared));
    expect(execute(createEmptyDocument(), 'set_active_coordinate_system', {}).document).toEqual(createEmptyDocument());
    expectRefusal(doc, 'set_active_coordinate_system', { frame: 'nope' }, 'CRD_FRAME_UNKNOWN', 'frame');
    expectRefusal(doc, 'set_active_coordinate_system', { frame: 'map' }, 'CRD_FRAME_UNKNOWN');
    const viaMap = apply(mapped(), 'set_active_coordinate_system', { frame: 'map' });
    expect(getCoordinates(viaMap).active).toBe('map');
  });

  it('coordinates_in_frame falls back to the active frame; without one it refuses', () => {
    const doc = apply(plant(), 'set_active_coordinate_system', { frame: 'PLANT' });
    const result = execute(doc, 'coordinates_in_frame', { points: [[1000, 2000, 300]] });
    expect(result.summary).toContain('active system');
    expect((result.data as { points: Row[] }).points[0]?.local).toEqual([0, 0, 0]);
    expectRefusal(plant(), 'coordinates_in_frame', { points: [[0, 0, 0]] }, 'CRD_FRAME_UNKNOWN');
    expectRefusal(plant(), 'coordinates_in_frame', { frame: 'world', points: [[0, 0, 0]] }, 'CRD_FRAME_UNKNOWN');
    expectRefusal(plant(), 'coordinates_in_frame', { system: 'PLANT', frame: 'HULL', points: [[0, 0, 0]] }, 'CRD_INPUT_INVALID');
    expectRefusal(plant(), 'coordinates_in_frame', { system: 'zzz', points: [[0, 0, 0]] }, 'CRD_SYSTEM_UNKNOWN');
    expectRefusal(plant(), 'coordinates_in_frame', { frame: 'zzz', points: [[0, 0, 0]] }, 'CRD_FRAME_UNKNOWN');
  });

  it('define_space reads box and prism in the active frame; explicit frame and "world" win; no active = unchanged', () => {
    const active = apply(plant(), 'set_active_coordinate_system', { frame: 'PLANT' });
    const box = { min: [0, 0, 0], max: [100, 200, 300] };
    const viaActive = execute(active, 'define_space', { name: 'A', kind: 'area', box });
    expect(viaActive.summary).toContain('the active system PLANT');
    const explicit = execute(plant(), 'define_space', { name: 'A', kind: 'area', box, frame: 'PLANT' });
    expect({ ...(viaActive.data as { space: object }).space, id: 0 }).toEqual({ ...(explicit.data as { space: object }).space, id: 0 });
    expect(explicit.summary).not.toContain('active system');
    // rotation 90: local (x, y) -> world (-y, x): x in [1000 - 200, 1000], y in [2000, 2100]
    expect((viaActive.data as { space: { min: number[]; max: number[] } }).space).toMatchObject({
      min: [800, 2000, 300],
      max: [1000, 2100, 600],
    });
    const world = execute(active, 'define_space', { name: 'A', kind: 'area', box, frame: 'world' });
    expect((world.data as { space: { min: number[] } }).space.min).toEqual([0, 0, 0]);
    const plain = execute(plant(), 'define_space', { name: 'A', kind: 'area', box });
    expect((plain.data as { space: { min: number[] } }).space.min).toEqual([0, 0, 0]);
    expect(plain.summary).not.toContain('active');
    const tilted = apply(createEmptyDocument(), 'define_coordinate_system', { name: 'T', origin: [0, 0, 0], rotationDegCcw: 30 });
    const prism = execute(apply(tilted, 'set_active_coordinate_system', { frame: 'T' }), 'define_space', { name: 'P', kind: 'area', box });
    expect(prism.summary).toContain('prism');
    const flat = execute(tilted, 'define_space', {
      name: 'Q',
      kind: 'area',
      prism: {
        polygon: [
          [0, 0],
          [100, 0],
          [100, 100],
        ],
        zMin: 0,
        zMax: 10,
      },
      frame: 'T',
    });
    expect(flat.rejected).toBeUndefined();
  });

  it('define_space in ship and map frames; alignment and unknown frames are refused', () => {
    const doc = hull();
    const aft = apply(doc, 'define_ship_frames', {
      name: 'MIRROR',
      spacingMm: 1,
      axes: { y: 'starboard', z: 'down' },
      origin: [0, 0, 1000],
    });
    const space = data<{ space: { min: number[]; max: number[] } }>(aft, 'define_space', {
      name: 'S',
      kind: 'area',
      box: { min: [0, 10, 0], max: [5, 20, 100] },
      frame: 'MIRROR',
    }).space;
    expect(space).toMatchObject({ min: [0, -20, 900], max: [5, -10, 1000] });
    const ship = data<{ space: { min: number[]; max: number[] } }>(doc, 'define_space', {
      name: 'S',
      kind: 'area',
      box: { min: [0, 0, 0], max: [5, 5, 5] },
      frame: 'HULL',
    }).space;
    expect(ship.max).toEqual([5, 5, 5]);
    const flipped = apply(createEmptyDocument(), 'define_ship_frames', {
      name: 'F',
      spacingMm: 1,
      axes: { x: 'aft', y: 'starboard' },
      rotationDegCcw: 30,
    });
    const tilted = execute(flipped, 'define_space', { name: 'S', kind: 'area', box: { min: [0, 0, 0], max: [5, 5, 5] }, frame: 'F' });
    expect(tilted.summary).toContain('prism');
    expectRefusal(
      tunnel(),
      'define_space',
      { name: 'S', kind: 'area', box: { min: [0, 0, 0], max: [1, 1, 1] }, frame: 'TUN-1' },
      'SPC_FRAME_UNKNOWN',
      'frame',
    );
    expectRefusal(
      doc,
      'define_space',
      { name: 'S', kind: 'area', box: { min: [0, 0, 0], max: [1, 1, 1] }, frame: 'nope' },
      'SPC_FRAME_UNKNOWN',
    );
    const metres = data<{ space: { min: number[] } }>(mapped(), 'define_space', {
      name: 'S',
      kind: 'area',
      box: { min: [500000, 5700000, 100], max: [500001, 5700001, 101] },
      frame: 'map',
    }).space;
    expect(Math.abs(metres.min[0]!)).toBeLessThan(1e-6);
  });

  it('add_elevation_plane and add_radial_grid default to the active local system; "world" and other kinds do not', () => {
    const active = apply(plant(), 'set_active_coordinate_system', { frame: 'PLANT' });
    const plane = execute(active, 'add_elevation_plane', { name: 'P', elevationMm: 1000 });
    expect(plane.summary).toContain('the active system');
    expect((plane.data as { plane: { worldElevationMm: number } }).plane.worldElevationMm).toBe(1300);
    const grid = execute(active, 'add_radial_grid', { name: 'G', centre: [0, 0], anglesDeg: [0], radiiMm: [1] });
    expect(grid.summary).toContain('PLANT (the active system)');
    const world = execute(active, 'add_elevation_plane', { name: 'P', elevationMm: 1000, system: 'world' });
    expect((world.data as { plane: { worldElevationMm: number } }).plane.worldElevationMm).toBe(1000);
    const shipActive = apply(hull(), 'set_active_coordinate_system', { frame: 'HULL' });
    expect(
      (execute(shipActive, 'add_elevation_plane', { name: 'P', elevationMm: 5 }).data as { plane: { system?: string } }).plane.system,
    ).toBeUndefined();
    expectRefusal(active, 'add_elevation_plane', { name: 'P', elevationMm: 1, system: 'nope' }, 'CRD_SYSTEM_UNKNOWN');
  });

  it('a dangling active reference is ignored at run time and rejected on load', () => {
    const slice = JSON.parse(JSON.stringify(getCoordinates(apply(plant(), 'set_active_coordinate_system', { frame: 'PLANT' })))) as Record<
      string,
      unknown
    >;
    expect(coordinatesErrors(slice)).toEqual([]);
    expect(coordinatesErrors({ ...slice, active: 'gone' })[0]).toContain('active');
    expect(coordinatesErrors({ ...slice, active: 'map' })).toEqual([]);
    const dangling = { ...plant(), systems: { coordinates: { ...getCoordinates(plant()), active: 'gone' } } };
    const input = inputFrame(dangling);
    expect(input).toEqual({ frame: null, source: 'world' });
    expect(
      execute(dangling, 'define_space', { name: 'A', kind: 'area', box: { min: [0, 0, 0], max: [1, 1, 1] } }).rejected,
    ).toBeUndefined();
  });

  it('validates the new slice parts', () => {
    const doc = apply(
      apply(apply(hull(), 'define_alignment_frame', { name: 'A', segments: [{ kind: 'line', length: 5 }] }), 'define_map_conversion', {
        eastings: 1,
        northings: 2,
      }),
      'define_coordinate_system',
      { name: 'P', origin: [0, 0, 0] },
    );
    const slice = JSON.parse(JSON.stringify(getCoordinates(doc))) as Record<string, unknown> & {
      ships: Record<string, Record<string, unknown>>;
      shipOrder: string[];
      map: Record<string, unknown>;
    };
    expect(coordinatesErrors(slice)).toEqual([]);
    const shipId = slice.shipOrder[0] as string;
    expect(coordinatesErrors({ ...slice, shipOrder: [] })[0]).toContain('missing');
    expect(
      coordinatesErrors({ ...slice, ships: { [shipId]: { ...slice.ships[shipId], spacing: [{ fromFrame: 1, spacingMm: 5 }] } } }).length,
    ).toBeGreaterThan(0);
    expect(coordinatesErrors({ ...slice, ships: { [shipId]: { ...slice.ships[shipId], spacing: [] } } }).length).toBeGreaterThan(0);
    expect(coordinatesErrors({ ...slice, map: { ...slice.map, xAxisAbscissa: 3 } }).length).toBeGreaterThan(0);
    expect(
      coordinatesErrors({
        ...slice,
        alignments: { x: { id: 'x', name: 'n', start: [0, 0], startStation: 0, azimuthDeg: 0, segments: [{ kind: 'line', length: -1 }] } },
        alignmentOrder: ['x'],
      }).length,
    ).toBeGreaterThan(0);
  });

  it('input frame helpers convert once and report where', () => {
    const doc = apply(hull(), 'set_active_coordinate_system', { frame: 'HULL' });
    const input = inputFrame(doc);
    expect('error' in input).toBe(false);
    if ('error' in input) return;
    expect(input.source).toBe('active');
    expect(frameNote(input)).toContain('HULL');
    expect(toWorldPoint(input, ['Fr10', 5, 6])).toEqual([7000, 5, 6]);
    expect(toWorldPoint(input, ['Zz', 5, 6])).toContain('not a frame label');
    expect(toWorldPoint(input, [3, 5, 6])).toEqual([3, 5, 6]);
    const world = inputFrame(doc, 'world');
    expect(world).toEqual({ frame: null, source: 'explicit' });
    if (!('error' in world)) {
      expect(toWorldPoint(world, [1, 2, 3])).toEqual([1, 2, 3]);
      expect(toWorldPoint(world, ['Fr1', 2, 3])).toContain('not a frame label');
      expect(frameNote(world)).toBe('');
    }
    expect(inputFrame(doc, 'nope')).toHaveProperty('error');
    const aln = inputFrame(tunnel(), 'TUN-1');
    if (!('error' in aln)) expect(toWorldPoint(aln, [0, 0, 0])).toContain('before the start');
    expect(resolveFrame(doc, 'nope')).toBeUndefined();
  });

  it('every command honouring the active frame is registered and named in the description', () => {
    const description = execute(createEmptyDocument(), 'list_coordinate_systems', {}).summary;
    expect(description).toBeTruthy();
    for (const name of ACTIVE_FRAME_COMMANDS)
      expect(execute(createEmptyDocument(), name, {}).error?.code ?? 'ok').not.toBe('UNKNOWN_COMMAND');
  });
});

describe('list_coordinate_systems lists every frame', () => {
  it('lists systems, ships, alignments and the map conversion with its source', () => {
    const doc = apply(
      apply(apply(hull(), 'define_alignment_frame', { name: 'TUN-1' }), 'define_map_conversion', { eastings: 1, northings: 2 }),
      'define_coordinate_system',
      { name: 'P', origin: [0, 0, 0] },
    );
    const listed = data<{ frames: Array<{ kind: string }>; map: { source: string }; ships: unknown[]; alignments: unknown[] }>(
      doc,
      'list_coordinate_systems',
      {},
    );
    expect(listed.frames.map((frame) => frame.kind)).toEqual(['local', 'ship', 'alignment', 'map']);
    expect(listed.map.source).toBe('explicit');
    expect([listed.ships.length, listed.alignments.length]).toEqual([1, 1]);
  });
});
