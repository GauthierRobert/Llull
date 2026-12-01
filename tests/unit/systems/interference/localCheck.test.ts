/** Local detect after an edit (FR-S3P-34, VC-S3P-30) and the clearance-distance geometry. */
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { type CadDocument, createEmptyDocument } from '@core/model/types';
import { apply } from '../../../helpers/commandAssertions';
import { getInterference } from '@aec/systems/interference/store';
import { boxSeparation } from '@aec/systems/interference/clearance';
import { reconcileLocalInterference } from '@aec/systems/interference/localCheck';
import { timeBudgetMs } from '../../../helpers/timeBudget';
import type { OrientedBox } from '@aec/industrial/clash/clashBoxes';
import { type Clash, findClashes } from '@aec/industrial/clash/clash';
import { findLocalClashes } from '@aec/industrial/clash/clashLocal';
import { scene } from './fixtures';
import { externalBodies } from '@aec/industrial/clash/clashSources';
import { SC01_LEGS, pumpToVessel, routedPumpToVessel } from '../../plant/piping/rteFixtures';

const pumpDoc = (): CadDocument =>
  apply(createEmptyDocument(), 'add_equipment', { name: 'Pump', mark: 'P-301', location: [0, 0], size: [1000, 600, 800], clearance: 500 });

describe('local interference check', () => {
  it('stores a new record and notes it in the summary of the command that created the hit (VC-S3P-30)', () => {
    const doc = apply(pumpDoc(), 'set_interference_aspects', { localCheck: true });
    const result = execute(doc, 'add_steel_member', { start: [-2000, 0, 600], end: [2000, 0, 600], profile: 'IPE300' });
    expect(result.summary).toContain('local interference check: 1 new (P-301');
    expect(result.summary).toContain('severe');
    const records = Object.values(getInterference(result.document).records);
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({ severity: 'severe', state: 'new', action: 'undefined' });
    expect(result.affected).toEqual(['member-1', 'member-1:body']);
  });

  it('a later full run keeps the locally found record', () => {
    const doc = apply(pumpDoc(), 'set_interference_aspects', { localCheck: true });
    const edited = apply(doc, 'add_steel_member', { start: [-2000, 0, 600], end: [2000, 0, 600], profile: 'IPE300' });
    const run = execute(edited, 'run_interference_check', {}).data as { counts: { new: number; kept: number } };
    expect(run.counts).toMatchObject({ new: 0, kept: 1 });
  });

  it('does nothing while off, and does not report a hit twice', () => {
    const off = execute(pumpDoc(), 'add_steel_member', { start: [-2000, 0, 600], end: [2000, 0, 600], profile: 'IPE300' });
    expect(off.summary).not.toContain('local interference');
    expect(off.document.systems).toBeUndefined();
    const on = apply(pumpDoc(), 'set_interference_aspects', { localCheck: true });
    const first = apply(on, 'add_steel_member', { start: [-2000, 0, 600], end: [2000, 0, 600], profile: 'IPE300' });
    const second = execute(first, 'add_steel_member', { start: [-2000, 3000, 600], end: [2000, 3000, 600], profile: 'IPE300' });
    expect(second.summary).not.toContain('local interference');
    expect(Object.keys(getInterference(second.document).records)).toHaveLength(1);
  });

  it('finds the same hits as the full run for the edited objects (maintenance zone, clearance rule)', () => {
    const base = apply(pumpDoc(), 'set_interference_aspects', { localCheck: true, clearanceMm: { 'equipment/member': 100 } });
    const withNear = apply(base, 'add_steel_member', { start: [-2000, 450, 900], end: [2000, 450, 900], profile: 'IPE300' });
    const withTray = apply(withNear, 'add_cable_tray', {
      points: [
        [-2000, -600, 400],
        [2000, -600, 400],
      ],
      width: 300,
      height: 60,
    });
    const local = Object.values(getInterference(withTray).records).map((record) => [record.id, record.severity]);
    const full = Object.values(getInterference(apply(withTray, 'run_interference_check', {})).records).map((record) => [
      record.id,
      record.severity,
    ]);
    expect(local.sort()).toEqual(full.sort());
    expect(local).toHaveLength(2);
  });

  it('stays quiet for a setting-only command and when the slice is absent (reconcile returns next)', () => {
    const { doc } = scene();
    const after = apply(doc, 'set_interference_aspects', { localCheck: true });
    expect(reconcileLocalInterference(doc, after).document).toBe(after);
    expect(reconcileLocalInterference(doc, doc).document).toBe(doc);
  });

  it('is fast for 100 changed objects (VC-S3P-30 budget 50 ms, doubled under coverage)', () => {
    let doc = apply(pumpDoc(), 'set_interference_aspects', { localCheck: true });
    for (let k = 0; k < 100; k++)
      doc = apply(doc, 'add_steel_member', { start: [-2000, 5000 + k * 400, 600], end: [2000, 5000 + k * 400, 600], profile: 'IPE300' });
    expect(Object.keys(getInterference(doc).records)).toHaveLength(0);
    const before = doc;
    const members = Object.keys(before.building?.elements ?? {}).filter((id) => id.startsWith('member'));
    const changed = { ...before, building: { ...before.building!, elements: { ...before.building!.elements } } };
    for (const id of members) changed.building.elements[id] = { ...(before.building!.elements[id] as object) } as never;
    const timings: number[] = [];
    for (let run = 0; run < 5; run++) {
      const start = performance.now();
      reconcileLocalInterference(before, changed);
      timings.push(performance.now() - start);
    }
    expect(members.length).toBeGreaterThanOrEqual(100);
    expect(timings.sort((x, y) => x - y)[2]).toBeLessThan(timeBudgetMs(50));
  });
});

describe('local check on replay', () => {
  it('replay_history regenerates the same records and notes', () => {
    let doc = apply(pumpDoc(), 'set_interference_aspects', { localCheck: true, clearanceMm: { 'equipment/member': 100 } });
    doc = apply(doc, 'add_steel_member', { start: [-2000, 0, 600], end: [2000, 0, 600], profile: 'IPE300' });
    doc = apply(doc, 'add_steel_member', { start: [-2000, 450, 900], end: [2000, 450, 900], profile: 'IPE300' });
    doc = apply(doc, 'run_interference_check', {});
    doc = apply(doc, 'add_cable_tray', {
      points: [
        [-2000, -600, 400],
        [2000, -600, 400],
      ],
      width: 300,
      height: 60,
    });
    const replayed = execute(doc, 'replay_history', {}).document;
    expect(Object.keys(getInterference(doc).records).length).toBeGreaterThanOrEqual(3);
    expect(getInterference(replayed)).toEqual(getInterference(doc));
  });
});

describe('boxSeparation', () => {
  const unit = (x: number): OrientedBox => ({
    center: [x, 0, 0] as [number, number, number],
    axes: [
      [1, 0, 0],
      [0, 1, 0],
      [0, 0, 1],
    ] as [[number, number, number], [number, number, number], [number, number, number]],
    half: [1, 1, 1] as [number, number, number],
  });
  it('is the face gap, negative when the boxes overlap', () => {
    expect(boxSeparation(unit(0), unit(5))).toBeCloseTo(3);
    expect(boxSeparation(unit(0), unit(1))).toBeCloseTo(-1);
  });
});

describe('local interference check of pipe runs', () => {
  const lineParams = {
    service: 'P',
    sequence: '1001',
    spec: 'CS150',
    dn: 100,
    from: 'P-101:N2',
    to: 'V-101:N1',
    designTempC: 60,
    designPressureBarG: 10,
  };

  it('notes a routed run through an existing member and stores the record the full run finds', () => {
    const probe = routedPumpToVessel();
    const crossing = externalBodies(probe.doc).find((body) => body.kind === 'solid' && body.box.half[2] > 1000);
    const z = (crossing?.box.center[2] ?? 0) as number;
    let doc = apply(pumpToVessel(), 'add_steel_member', { start: [-1500, 1800, z], end: [1500, 1800, z], profile: 'IPE300' });
    doc = apply(doc, 'set_interference_aspects', { localCheck: true });
    doc = apply(doc, 'create_pipeline', lineParams);
    const lineId = doc.plant?.piping?.lineOrder.at(-1) as string;
    const result = execute(doc, 'route_pipe', { lineId, from: { portId: 'P-101:N2' }, to: { portId: 'V-101:N1' }, legs: SC01_LEGS });
    expect(result.summary).toContain('local interference check: 1 new');
    const local = Object.values(getInterference(result.document).records);
    expect(local).toHaveLength(1);
    expect(local[0]).toMatchObject({ severity: 'severe', state: 'new' });
    const full = Object.values(getInterference(apply(result.document, 'run_interference_check', {})).records);
    expect(full.map((record) => record.id)).toEqual(local.map((record) => record.id));
  });

  it('queries only the neighbours of the changed run in a large model (VC-S3P-30 budget)', () => {
    let doc = pumpToVessel();
    for (let k = 0; k < 400; k++)
      doc = apply(doc, 'add_steel_member', { start: [-3000, 9000 + k * 300, 600], end: [3000, 9000 + k * 300, 600], profile: 'IPE200' });
    const probe = routedPumpToVessel();
    const crossing = externalBodies(probe.doc).find((body) => body.kind === 'solid' && body.box.half[2] > 1000);
    const z = (crossing?.box.center[2] ?? 0) as number;
    doc = apply(doc, 'add_steel_member', { start: [-1500, 1800, z], end: [1500, 1800, z], profile: 'IPE300' });
    doc = apply(doc, 'create_pipeline', lineParams);
    const lineId = doc.plant?.piping?.lineOrder.at(-1) as string;
    const routed = apply(doc, 'route_pipe', { lineId, from: { portId: 'P-101:N2' }, to: { portId: 'V-101:N1' }, legs: SC01_LEGS });
    const runId = Object.keys(routed.plant?.piping?.runs ?? {})[0] as string;
    const timings: number[] = [];
    let local: Clash[] = [];
    for (let run = 0; run < 5; run++) {
      const start = performance.now();
      local = findLocalClashes(routed, new Set([runId]), 5);
      timings.push(performance.now() - start);
    }
    expect(Object.keys(routed.building?.elements ?? {}).length).toBeGreaterThan(400);
    expect(timings.sort((x, y) => x - y)[2]).toBeLessThan(timeBudgetMs(50));
    const full = findClashes(routed, null, 5);
    const involving = (clash: Clash): boolean => clash.a.startsWith(runId) || clash.b.startsWith(runId);
    expect(local.length).toBeGreaterThan(0);
    expect(local).toEqual(full.filter(involving));
  });

  it('stays quiet for a run that clears everything', () => {
    const doc = apply(pumpToVessel(), 'set_interference_aspects', { localCheck: true });
    const withLine = apply(doc, 'create_pipeline', lineParams);
    const lineId = withLine.plant?.piping?.lineOrder.at(-1) as string;
    const result = execute(withLine, 'route_pipe', { lineId, from: { portId: 'P-101:N2' }, to: { portId: 'V-101:N1' }, legs: SC01_LEGS });
    expect(result.summary).not.toContain('local interference');
  });
});
