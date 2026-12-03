/** The conveyor slice under load and in other units (S3P-CIV-03): validation, orphans, units, a path that no longer derives, reconcile after a foreign edit. */
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { createEmptyDocument, type CadDocument } from '@core/model/types';
import { externalBodies } from '@aec/industrial/clash/clashSources';
import { materialHandlingBodies } from '@aec/plant/materialHandling/bodies';
import { getMaterialHandling, withMaterialHandling } from '@aec/plant/materialHandling/model';
import { materialHandlingErrors } from '@aec/plant/materialHandling/validate';
import { apply, data } from '../../../helpers/commandAssertions';

function plant(): CadDocument {
  let doc = apply(createEmptyDocument(), 'set_units', { units: 'mm' });
  doc = apply(doc, 'add_belt_conveyor', { start: [0, 0, 6000], sections: [{ kind: 'straight', lengthMm: 30000 }], beltWidthMm: 1000 });
  return apply(doc, 'add_transfer_chute', { from: 'CV-1', to: { point: [34000, 0, 3000] } });
}

describe('materialHandling slice validation', () => {
  it('accepts a slice the commands wrote and reports shape, order and reserved-key errors', () => {
    const slice = getMaterialHandling(plant());
    expect(materialHandlingErrors(undefined)).toEqual([]);
    expect(materialHandlingErrors(slice)).toEqual([]);
    expect(materialHandlingErrors({ ...slice, conveyorOrder: [] }).join(' ')).toMatch(/conveyorOrder/);
    expect(materialHandlingErrors({ ...slice, chuteOrder: ['chute-x'] }).join(' ')).toMatch(/chuteOrder/);
    expect(materialHandlingErrors({ ...slice, version: 2 }).length).toBeGreaterThan(0);
    const [id] = slice.conveyorOrder;
    const broken = { ...slice, conveyors: { [id as string]: { ...slice.conveyors[id as string], beltWidthMm: -1 } } };
    expect(materialHandlingErrors(broken).length).toBeGreaterThan(0);
  });
});

describe('derivation in other states', () => {
  it('derives nothing, exports nothing and checks nothing in a document that is not in mm', () => {
    const doc = { ...plant(), units: 'm' } as CadDocument;
    expect(externalBodies(doc).filter((body) => body.id.startsWith('conv-'))).toEqual([]);
    const lines = (execute(doc, 'quantity_takeoff', {}).data as { lines?: Array<{ key: string }> } | undefined)?.lines ?? [];
    expect(lines.filter((line) => line.key.startsWith('beltConveyor'))).toEqual([]);
  });

  it('a conveyor whose path no longer derives has no bodies and is reported by check_conveyor; the chute that needs it too', () => {
    const doc = plant();
    const slice = getMaterialHandling(doc);
    const [id] = slice.conveyorOrder as [string];
    const record = slice.conveyors[id];
    if (record === undefined) throw new Error('no conveyor');
    const broken = withMaterialHandling(doc, {
      ...slice,
      conveyors: { [id]: { ...record, sections: [{ kind: 'straight', lengthMm: -5 }] } },
    });
    expect(materialHandlingBodies(broken)).toEqual([]);
    const report = data<{ findings: Array<{ code: string }> }>(broken, 'check_conveyor', {});
    expect(report.findings.map((finding) => finding.code).sort()).toEqual(['CHT_CONVEYOR_UNKNOWN', 'CNV_PATH_INVALID']);
  });

  it('a foreign command that changes the slice re-derives the bodies (reconcile), and the unchanged slice keeps the document identical', () => {
    const doc = plant();
    const slice = getMaterialHandling(doc);
    const [id] = slice.conveyorOrder as [string];
    const record = slice.conveyors[id];
    if (record === undefined) throw new Error('no conveyor');
    const moved = withMaterialHandling(doc, { ...slice, conveyors: { [id]: { ...record, origin: [0, 0, 7000] } } });
    const result = execute(moved, 'set_units', { units: 'mm' });
    expect(result.document.entities[`${id}/belt`]).toBeDefined();
    const same = execute(doc, 'select_entities', { ids: [] });
    expect(same.document.entities).toEqual(doc.entities);
  });
});
