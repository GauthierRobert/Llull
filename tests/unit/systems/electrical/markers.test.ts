/** Cable markers: place / remove / schedule, re-derivation with the route, load validation (S3P-ELE-08). */
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import type { CadDocument } from '@core/model/types';
import { MAX_ELECTRICAL_RECORDS, getElectrical } from '@aec/systems/electrical/model';
import { markerCountBound, withDerivedMarkers } from '@aec/systems/electrical/markers/deriveMarkers';
import { electricalErrors } from '@aec/systems/electrical/validate';
import { apply, data, expectRefusal } from '../../../helpers/commandAssertions';
import { cableParams, trayDoc } from './fixtures';

interface Placed {
  markers: Array<{ id: string; tag: string; cable: string; kind: string; distanceMm: number }>;
}
interface Schedule {
  rows: Array<{ tag: string; kind: string; distanceMm: number; run: string | null; stale: boolean }>;
  files: Array<{ content: string }>;
  counts: { total: number; byKind: Record<string, number> };
}

const routed = (): CadDocument =>
  apply(apply(trayDoc(), 'import_cable_list', { rows: [cableParams('C-1')] }), 'route_cables', { all: true });
const SPEC = { all: true, intervalMm: 10000, atTrayEntries: true };

describe('cable markers', () => {
  it('places end, interval and entry markers with tags from the cable tag', () => {
    const result = execute(routed(), 'place_cable_markers', SPEC);
    const { markers } = result.data as Placed;
    const length = getElectrical(result.document).paths[Object.keys(getElectrical(result.document).paths)[0] as string]
      ?.routedLengthMm as number;
    expect(markers.filter((marker) => marker.kind === 'end').map((marker) => marker.tag)).toEqual(['C-1-F', 'C-1-T']);
    expect(markers.find((marker) => marker.tag === 'C-1-T')?.distanceMm).toBeCloseTo(length, 3);
    expect(markers.filter((marker) => marker.kind === 'interval').map((marker) => marker.tag)).toEqual(
      Array.from({ length: Math.ceil(length / 10000) - 1 }, (_, index) => `C-1-M${index + 1}`),
    );
    expect(markers.filter((marker) => marker.kind === 'tray_entry').map((marker) => marker.tag)).toEqual(['C-1-E1']);
    expect(result.affected).toEqual(markers.map((marker) => marker.id));
    expect(electricalErrors(getElectrical(result.document))).toEqual([]);
  });

  it('is pure and refuses unknown, unrouted, empty requests', () => {
    const doc = routed();
    const before = JSON.stringify(doc);
    execute(doc, 'place_cable_markers', SPEC);
    expect(JSON.stringify(doc)).toBe(before);
    expectRefusal(doc, 'place_cable_markers', { cableIds: ['NOPE'] }, 'ELC_UNKNOWN_CABLE');
    expectRefusal(doc, 'place_cable_markers', { all: true, atEnds: false }, 'ELC_MARKER_INVALID');
    const unrouted = apply(trayDoc(), 'import_cable_list', { rows: [cableParams('C-2')] });
    expectRefusal(unrouted, 'place_cable_markers', { all: true }, 'ELC_CABLE_UNROUTED');
    expectRefusal(doc, 'remove_cable_markers', { cableIds: ['NOPE'] }, 'ELC_UNKNOWN_CABLE');
    expectRefusal(doc, 'marker_schedule', { cableIds: ['NOPE'] }, 'ELC_UNKNOWN_CABLE');
  });

  it('schedules the markers with a CSV, and re-derives them when the cable is routed again', () => {
    const placed = apply(routed(), 'place_cable_markers', SPEC);
    const schedule = data<Schedule>(placed, 'marker_schedule', {});
    expect(schedule.counts.total).toBe(schedule.rows.length);
    expect(schedule.counts.byKind['end']).toBe(2);
    expect(schedule.files[0]?.content.split('\n')[0]).toBe('tag,cable,kind,side,distanceMm,x,y,z,run,stale');
    expect(data<Schedule>(placed, 'marker_schedule', { cableIds: ['C-1'] }).rows).toHaveLength(schedule.rows.length);
    const longer = apply(placed, 'route_containment', {
      specId: 'LADDER-300',
      type: 'ladder',
      widthMm: 300,
      segregation: 'lv_power',
      from: { point: [0, 15000, 4000], direction: [1, 0, 0] },
      legs: [{ direction: '+X', length: 5000 }],
    });
    const rerouted = apply(longer, 'route_cables', { all: true });
    expect(data<Schedule>(rerouted, 'marker_schedule', {}).rows.map((row) => row.tag)).toEqual(schedule.rows.map((row) => row.tag));
  });

  it('follows the cable rename, drops the markers on remove and keeps the document otherwise', () => {
    const placed = apply(routed(), 'place_cable_markers', { all: true });
    const slice = getElectrical(placed);
    const renamed = {
      ...placed,
      systems: {
        ...placed.systems,
        electrical: {
          ...slice,
          cables: Object.fromEntries(Object.entries(slice.cables).map(([id, cable]) => [id, { ...cable, tag: 'C-9' }])),
        },
      },
    };
    expect(data<Schedule>(renamed, 'marker_schedule', {}).rows.map((row) => row.tag)).toEqual(['C-9-F', 'C-9-T']);
    const removed = execute(placed, 'remove_cable_markers', { all: true });
    expect(removed.affected).toHaveLength(2);
    expect(getElectrical(removed.document).markerOrder).toEqual([]);
    const none = execute(removed.document, 'remove_cable_markers', { all: true });
    expect(none.affected).toEqual([]);
    expect(none.document).toBe(removed.document);
  });

  it('keeps the marker count bounded: minimum interval, total cap, cap on re-route, load bound', () => {
    const doc = routed();
    const length = Object.values(getElectrical(doc).paths)[0]?.routedLengthMm as number;
    expectRefusal(doc, 'place_cable_markers', { all: true, intervalMm: 50 }, 'CMD_INVALID_PARAMS');
    const cableId = Object.keys(getElectrical(doc).cables)[0] as string;
    const base = getElectrical(doc);
    const longPath = {
      ...(base.paths[cableId] as object),
      points: [
        [0, 0, 0],
        [1e9, 0, 0],
      ],
      edgeIds: [],
    } as never;
    const huge = {
      ...base,
      paths: { [cableId]: longPath },
      markerSpecs: { [cableId]: { atEnds: true, atTrayEntries: false, intervalMm: 100 } },
    };
    expect(markerCountBound(huge)).toBeGreaterThan(MAX_ELECTRICAL_RECORDS);
    expect(withDerivedMarkers(huge)).toBe(huge);
    expect(markerCountBound(base)).toBe(0);
    const slice = getElectrical(doc) as unknown as Record<string, unknown>;
    expect(
      electricalErrors({
        ...slice,
        markerSpecs: { [Object.keys(getElectrical(doc).cables)[0] as string]: { atEnds: true, atTrayEntries: false, intervalMm: 0.001 } },
      }).length,
    ).toBeGreaterThan(0);
    const many = { ...slice, markerOrder: Array.from({ length: MAX_ELECTRICAL_RECORDS + 1 }, (_, index) => `m${index}`) };
    expect(electricalErrors(many).length).toBeGreaterThan(0);
  });

  it('rejects malformed marker records at load', () => {
    const placed = apply(routed(), 'place_cable_markers', { all: true });
    const slice = getElectrical(placed) as unknown as Record<string, unknown>;
    expect(electricalErrors({ ...slice, markerSpecs: { ghost: { atEnds: true, atTrayEntries: false } } }).join()).toContain(
      'no such cable',
    );
    expect(electricalErrors({ ...slice, markerOrder: [] }).join()).toContain('is missing');
    expect(electricalErrors({ ...slice, markerSpecs: { x: { atEnds: 'yes' } } }).length).toBeGreaterThan(0);
  });
});
