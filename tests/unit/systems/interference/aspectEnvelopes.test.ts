/**
 * S3P-REF-06 (FR-S3P-32 / FR-SVC-21): maintenance and operational envelopes of piping parts join the interference check. Hand calculations on the operator stub (NPS 4 Class 150 gate valve:
 * handwheel 400 x 30 topping at 650 above the axis; WN flange 228.6 OD, 22.4 thick, bolt circle 190.5, bolts 15.875).
 */
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { createEmptyDocument, type CadDocument } from '@core/model/types';
import { aspectBodies } from '@aec/systems/interference/aspectSources';
import { apply, data, ok } from '../../../helpers/commandAssertions';
import { rteJson } from '../../plant/piping/rteFixtures';

type Row = Record<string, unknown>;
const withoutUndefined = (row: Row): Row => Object.fromEntries(Object.entries(row).filter(([, value]) => value !== undefined));

/** The operator stub catalogue (the first of spec CS150OP) with one gate valve row: the 650 / 400 x 30 operator, then `extra` fields (undefined removes one). */
const operatorCatalogue = (extra: Row): Row => ({
  ...rteJson('catalog_stub_operators.json'),
  families: [
    {
      id: 'asme-b16.10-gate-operators-rte-stub',
      type: 'valveGate',
      standard: 'ASME B16.10',
      dimensionalStandard: 'ASME',
      ends: ['FL'],
      sizes: [
        withoutUndefined({
          nps: 4,
          class: 150,
          facing: 'RF',
          faceToFace: 229,
          stemHeight: 650,
          handwheelDiameter: 400,
          handwheelThickness: 30,
          ...extra,
          provenance: { sourceId: 'test', citation: 'test input' },
        }),
      ],
    },
  ],
});

/** A DN100 run on CS150OP (x 0 -> 6000 at z 0) with a gate valve at x = 3000, stem up; `catalogue` extra row fields come first in the search. */
function valveRun(extra: Row = {}): { doc: CadDocument; runId: string } {
  let doc = apply(createEmptyDocument(), 'set_units', { units: 'mm' });
  doc = apply(doc, 'import_piping_catalog', { catalog: rteJson('catalog_stub_cs150.json') });
  doc = apply(doc, 'import_piping_catalog', { catalog: operatorCatalogue(extra) });
  doc = apply(doc, 'import_pipe_spec', { spec: rteJson('spec_cs150_operators.json') });
  doc = apply(doc, 'create_pipeline', { service: 'P', sequence: '7001', spec: 'CS150OP', dn: 100 });
  const lineId = doc.plant?.piping?.lineOrder[0] as string;
  doc = apply(doc, 'add_tie_in_point', { tag: 'A', position: [0, 0, 0], direction: [1, 0, 0], dn: 100, endType: 'BW' });
  doc = apply(doc, 'add_tie_in_point', { tag: 'B', position: [6000, 0, 0], direction: [-1, 0, 0], dn: 100, endType: 'BW' });
  const [a, b] = doc.plant?.piping?.tieInOrder as [string, string];
  const routed = ok(doc, 'route_pipe', { lineId, from: { portId: a }, to: { portId: b } });
  const runId = (routed.data as { runId: string }).runId;
  const placed = ok(routed.document, 'insert_inline_component', { runId, type: 'valveGate', at: { leg: 0, centreDistance: 3000 } });
  return { doc: placed.document, runId };
}

const withBeam = (doc: CadDocument, z: number): CadDocument =>
  apply(doc, 'add_steel_member', { start: [2000, 0, z], end: [4000, 0, z], profile: 'IPE300' });

const envelope = (doc: CadDocument, suffix: string): ReturnType<typeof aspectBodies>[number] | undefined =>
  aspectBodies(doc).find((body) => body.id.endsWith(suffix));

describe('piping envelopes (S3P-REF-06)', () => {
  const s = valveRun();

  it('a gate valve gets an operator access (operational) and a rising-stem withdrawal (maintenance), both oriented along the stem', () => {
    const access = envelope(s.doc, '/operatorAccess');
    const stem = envelope(s.doc, '/stemWithdrawal');
    expect([access?.aspect, stem?.aspect]).toEqual(['operational', 'maintenance']);
    // access: from the wheel bottom (650 - 30 = 620) up to 650 + 300, radius 200 + 300; stem: 650 -> 1300 (the stem height), radius 200.
    expect(access?.box.center).toEqual([3000, 0, (620 + 950) / 2]);
    expect(access?.box.half).toEqual([500, 500, 165]);
    expect(stem?.box.center).toEqual([3000, 0, (650 + 1300) / 2]);
    expect(stem?.box.half).toEqual([200, 200, 325]);
    expect(access?.ownerId).toBe(s.runId);
  });

  it('a flange gets a bolt-removal disc: radius 190.5 / 2 + 15.875, 2 x stud (2 x 22.4 + 2 x 15.875) deep centred on the joint face', () => {
    const flange = aspectBodies(s.doc).find((body) => body.id.endsWith('/boltRemoval'));
    expect(flange?.aspect).toBe('maintenance');
    const stud = 2 * 22.4 + 2 * 15.875;
    expect(flange?.box.half[2]).toBeCloseTo(stud, 9);
    expect(flange?.box.half[0]).toBeCloseTo(190.5 / 2 + 15.875, 9);
  });

  it('a beam in the operator access is optional by default (maintenance), severe once operational is required, and absent with the beam out of reach', () => {
    const near = withBeam(s.doc, 1000);
    const first = ok(near, 'run_interference_check', {});
    const record = first.data as { records: Array<{ pair: string[]; aspects: string[]; severity: string }> };
    const valve = record.records.find((entry) => entry.pair.includes(s.runId));
    expect(valve).toMatchObject({ pair: ['member-1', s.runId], aspects: ['physical', 'maintenance'], severity: 'optional' });
    const required = apply(near, 'set_interference_aspects', { aspects: { operational: 'required' } });
    const second = ok(required, 'run_interference_check', {});
    const severe = (second.data as { records: Array<{ pair: string[]; aspects: string[]; severity: string }> }).records.find((entry) =>
      entry.pair.includes(s.runId),
    );
    expect(severe).toMatchObject({ aspects: ['physical', 'operational'], severity: 'severe' });
    const far = ok(withBeam(s.doc, 3000), 'run_interference_check', {});
    expect((far.data as { records: Array<{ pair: string[] }> }).records.some((entry) => entry.pair.includes(s.runId))).toBe(false);
  });

  it('is pure: the check leaves the entities and the run untouched', () => {
    const near = withBeam(s.doc, 1000);
    const before = JSON.stringify([near.entities, near.plant]);
    execute(near, 'run_interference_check', {});
    expect(JSON.stringify([near.entities, near.plant])).toBe(before);
  });

  it('a catalogue row dim wins over the class rule: stemWithdrawalMm 100, operatingClearanceMm 50, maintenanceClearanceMm 40', () => {
    const custom = valveRun({ stemWithdrawalMm: 100, operatingClearanceMm: 50, maintenanceClearanceMm: 40 });
    expect(envelope(custom.doc, '/stemWithdrawal')?.box.half[2]).toBeCloseTo(50, 9);
    expect(envelope(custom.doc, '/operatorAccess')?.box.half).toEqual([250, 250, (30 + 50) / 2]);
    expect(envelope(custom.doc, '/bodyClearance')?.aspect).toBe('maintenance');
  });

  it('a valve row without a stem height has no operator envelopes (nothing is guessed), only its flanges keep bolt-removal discs', () => {
    const plain = valveRun({ stemHeight: undefined, handwheelDiameter: undefined, handwheelThickness: undefined });
    expect(envelope(plain.doc, '/operatorAccess')).toBeUndefined();
    expect(envelope(plain.doc, '/stemWithdrawal')).toBeUndefined();
    expect(envelope(plain.doc, '/boltRemoval')).toBeDefined();
  });

  it('a pipe piece between two flanged joints is a removable spool: lifted out through the flange outside diameter', () => {
    const second = ok(s.doc, 'insert_inline_component', { runId: s.runId, type: 'valveGate', at: { leg: 0, centreDistance: 3700 } });
    const spools = aspectBodies(second.document).filter((body) => body.id.endsWith('/spoolRemoval'));
    expect(spools).toHaveLength(1);
    expect(spools[0]?.aspect).toBe('maintenance');
    expect(spools[0]?.box.half[0]).toBeCloseTo(228.6 / 2, 9);
    expect(aspectBodies(s.doc).some((body) => body.id.endsWith('/spoolRemoval'))).toBe(false);
  });

  it('a non-mm document and an empty document have no envelopes', () => {
    expect(aspectBodies(apply(s.doc, 'set_units', { units: 'm' }))).toEqual([]);
    expect(data(apply(s.doc, 'set_units', { units: 'mm' }), 'run_interference_check', {})).toHaveProperty('counts');
  });
});
