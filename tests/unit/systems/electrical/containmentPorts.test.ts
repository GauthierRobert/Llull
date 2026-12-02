/**
 * Gap 12 S3P-M8, S3P-EQP-05: route_containment starts and ends on the cableway / conduit service ports of equipment (add_equipment_port), the way route_duct reads
 * HVAC ports; a run on a port is not an open end; extending the run drops the port it left.
 */
import { describe, expect, it } from 'vitest';
import { createEmptyDocument, type CadDocument } from '@core/model/types';
import { execute } from '@core/commands/registry';
import { resolveServicePort } from '@aec/systems/ports/model';
import { apply } from '../../../helpers/commandAssertions';
import { CONDUIT_SPEC, LADDER_SPEC, check, run as runOf } from './fixtures';

const recordId = (doc: CadDocument, portId: string): string | undefined => resolveServicePort(doc, portId)?.recordId;

const port = (mark: string, discipline: string, position: number[], direction: number[]): Record<string, unknown> => ({
  equipment: 'MCC-1',
  mark,
  discipline,
  location: { position, direction },
});

function scene(): CadDocument {
  let doc = createEmptyDocument();
  doc = apply(doc, 'add_equipment', { name: 'MCC', mark: 'MCC-1', location: [1000, 2000], size: [2000, 600, 2200], weight: 900 });
  doc = apply(doc, 'import_containment_spec', { spec: LADDER_SPEC });
  doc = apply(doc, 'import_containment_spec', { spec: CONDUIT_SPEC });
  doc = apply(doc, 'add_equipment_port', port('E1', 'cableway', [1000, 0, 2200], [0, 0, 1]));
  doc = apply(doc, 'add_equipment_port', port('E3', 'cableway', [1000, 0, 1500], [1, 0, 0]));
  doc = apply(doc, 'add_equipment_port', port('C1', 'conduit', [-1000, 0, 1000], [-1, 0, 0]));
  return apply(doc, 'add_equipment_port', { ...port('H1', 'hvac', [0, 300, 1000], [0, 1, 0]), shape: 'round', diameterMm: 300 });
}

const ladder = (extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  specId: 'LADDER-300',
  type: 'ladder',
  widthMm: 300,
  segregation: 'lv_power',
  from: { port: 'MCC-1:E1' },
  legs: [{ direction: '+Z', length: 1800 }],
  ...extra,
});

describe('route_containment on equipment service ports', () => {
  it('starts on a cableway port: the start is the port position and the run keeps the port id', () => {
    const doc = apply(scene(), 'route_containment', ladder());
    const run = runOf(doc);
    expect(run.start).toEqual([2000, 2000, 2200]);
    expect(run.fromPortId).toBe(recordId(doc, 'MCC-1:E1'));
    expect(run.toPortId).toBeUndefined();
  });

  it('starts a conduit run on a conduit port; the first leg must leave along the port direction', () => {
    const doc = apply(scene(), 'route_containment', {
      specId: 'EMT',
      type: 'conduit',
      size: '1',
      segregation: 'lv_power',
      from: { port: 'MCC-1:C1' },
      legs: [{ direction: '-X', length: 3000 }],
    });
    expect(runOf(doc).start).toEqual([0, 2000, 1000]);
    const wrong = execute(scene(), 'route_containment', ladder({ legs: [{ direction: '+X', length: 1000 }] }));
    expect(wrong.error?.code).toBe('ELC_ROUTE_INVALID');
    expect(wrong.summary).toContain('first leg does not leave along the start direction');
  });

  it('refuses a port of another discipline, in both directions, and an unknown port', () => {
    const hvac = execute(scene(), 'route_containment', ladder({ from: { port: 'MCC-1:H1' } }));
    expect(hvac.error?.code).toBe('ELC_ROUTE_INVALID');
    expect(hvac.summary).toContain('is a hvac port: a ladder run uses a cableway port');
    const conduitOnTray = execute(
      scene(),
      'route_containment',
      ladder({ from: { port: 'MCC-1:C1' }, legs: [{ direction: '-X', length: 1000 }] }),
    );
    expect(conduitOnTray.summary).toContain('uses a cableway port');
    const unknown = execute(scene(), 'route_containment', ladder({ from: { port: 'MCC-1:ZZ' } }));
    expect(unknown.error?.code).toBe('ELC_ROUTE_INVALID');
    expect(unknown.document.systems?.electrical?.runOrder ?? []).toEqual([]);
  });

  it('ends on a port: the last corner must be on it (ELC_PORT_MISMATCH otherwise); a run on a port is not an open end', () => {
    let doc = apply(scene(), 'add_equipment', { name: 'DB', mark: 'DB-1', location: [2000, 8000], size: [600, 400, 2000], weight: 100 });
    doc = apply(doc, 'add_equipment_port', { ...port('E2', 'cableway', [0, 0, 2200], [0, 0, 1]), equipment: 'DB-1' });
    const mismatch = execute(doc, 'route_containment', ladder({ to: { port: 'DB-1:E2' } }));
    expect(mismatch.error?.code).toBe('ELC_PORT_MISMATCH');
    expect(mismatch.summary).toContain('not on port DB-1:E2');
    const wrongKind = execute(doc, 'route_containment', ladder({ to: { port: 'MCC-1:C1' } }));
    expect(wrongKind.error?.code).toBe('ELC_PORT_MISMATCH');
    const missing = execute(doc, 'route_containment', ladder({ to: { port: 'DB-1:NOPE' } }));
    expect(missing.summary).toContain('no service port DB-1:NOPE');
    const routed = apply(
      doc,
      'route_containment',
      ladder({
        legs: [
          { direction: '+Z', length: 1800 },
          { direction: '+Y', length: 6000 },
          { direction: '-Z', length: 1800 },
        ],
        to: { port: 'DB-1:E2' },
      }),
    );
    expect(runOf(routed).toPortId).toBe(recordId(routed, 'DB-1:E2'));
    const open = check(routed).findings.filter((finding) => finding.code === 'ELC_OPEN_END');
    expect(open).toEqual([]);
    const free = check(
      apply(
        scene(),
        'route_containment',
        ladder({
          legs: [
            { direction: '+Z', length: 1800 },
            { direction: '+X', length: 5000 },
          ],
        }),
      ),
    ).findings.filter((finding) => finding.code === 'ELC_OPEN_END');
    expect(free).toHaveLength(1);
  });

  it('extending a run at its end drops the port it ended on; tiers keep the ports on the first tier only', () => {
    let doc = apply(scene(), 'add_equipment', { name: 'DB', mark: 'DB-1', location: [2000, 8000], size: [600, 400, 2000], weight: 100 });
    doc = apply(doc, 'add_equipment_port', { ...port('E2', 'cableway', [0, 0, 2200], [0, 0, 1]), equipment: 'DB-1' });
    doc = apply(
      doc,
      'route_containment',
      ladder({
        legs: [
          { direction: '+Z', length: 1800 },
          { direction: '+Y', length: 6000 },
          { direction: '-Z', length: 1800 },
        ],
        to: { port: 'DB-1:E2' },
      }),
    );
    const id = runOf(doc).id;
    const extended = apply(doc, 'route_containment', {
      specId: 'LADDER-300',
      type: 'ladder',
      from: { run: id, end: 'end' },
      legs: [{ direction: '+X', length: 1000 }],
    });
    expect(runOf(extended).toPortId).toBeUndefined();
    expect(runOf(extended).fromPortId).toBe(recordId(doc, 'MCC-1:E1'));
    const tiered = apply(
      scene(),
      'route_containment',
      ladder({ from: { port: 'MCC-1:E3' }, legs: [{ direction: '+X', length: 1000 }], tiers: { count: 2, pitchMm: 400 } }),
    );
    expect(runOf(tiered, 0).fromPortId).toBe(recordId(doc, 'MCC-1:E3'));
    expect(runOf(tiered, 1).fromPortId).toBeUndefined();
  });

  it('a run starting on a port follows no equipment move: the port does, and the saved run still validates', () => {
    const doc = apply(scene(), 'route_containment', ladder());
    const moved = apply(doc, 'move_building_element', { elementIds: ['equipment-1'], delta: [500, 0] });
    const ports = (execute(moved, 'equipment_ports', { equipment: 'MCC-1' }).data as { ports: Record<string, { position: number[] }> })
      .ports;
    expect(ports['MCC-1:E1']?.position).toEqual([2500, 2000, 2200]);
    expect(runOf(moved).start).toEqual([2000, 2000, 2200]);
  });

  it('lifecycle: a moved run end is open again, deleted equipment leaves the end open, a rename keeps the port (record id)', () => {
    const open = (doc: CadDocument): number => check(doc).findings.filter((finding) => finding.code === 'ELC_OPEN_END').length;
    const base = apply(
      scene(),
      'route_containment',
      ladder({ from: { port: 'MCC-1:E3' }, legs: [{ direction: '+X', length: 3000 }] }),
    );
    // the start is on the port; only the far end is free
    expect(open(base)).toBe(1);
    const moved = apply(base, 'move_building_element', { elementIds: ['equipment-1'], delta: [0, 5000] });
    expect(open(moved)).toBe(2);
    const deleted = execute(base, 'delete_building_element', { elementIds: ['equipment-1'] });
    expect(deleted.rejected).toBeUndefined();
    expect(open(deleted.document)).toBe(2);
    const renamed = apply(base, 'rename_equipment_tag', { renames: [{ equipment: 'MCC-1', tag: 'MCC-9' }] });
    expect(open(renamed)).toBe(1);
    expect(runOf(renamed).fromPortId).toBe(runOf(base).fromPortId);
    const again = execute(renamed, 'route_containment', ladder({ from: { port: 'MCC-9:E1' }, legs: [{ direction: '+Z', length: 500 }] }));
    expect(again.rejected).toBeUndefined();
  });
});
