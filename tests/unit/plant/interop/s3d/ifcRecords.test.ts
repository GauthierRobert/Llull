/** Plant 11 S3D perf: the facts taken from the writer's own records equal the facts of the re-parsed text (check_s3d_export skips the re-read). */

import { describe, expect, it } from 'vitest';
import type { CadDocument } from '@core/model/types';
import { readStep, stepFileOfRecords, type StepEntity, type StepValue } from '@lib/stepRead';
import { buildIfc } from '@aec/building/exchange/ifcBuild';
import { ifcS3dRun } from '@aec/building/exchange/ifcS3d';
import { getBuilding } from '@aec/building/model';
import { ifcFacts, ifcFactsOf } from '@aec/plant/interop/s3d/views/ifcParse';
import { apply } from '../../../../helpers/commandAssertions';
import { classifiedDocument, referenceDocument } from './ifcProfileFixtures';

import { routedPumpToVessel } from '../../piping/rteFixtures';

const OPTIONS = { ports: true, systems: 'line', hierarchy: true } as const;

function bothFacts(doc: CadDocument): {
  fromText: ReturnType<typeof ifcFacts>;
  fromRecords: ReturnType<typeof ifcFacts>;
  entities: number;
} {
  const s3d = doc.plant?.s3d ?? null;
  if (s3d === null) throw new Error('no s3d profile');
  const run = ifcS3dRun(s3d, getBuilding(doc).project.name);
  const text = buildIfc(doc, '1970-01-01T00:00:00', 'IFC4', { ...OPTIONS, s3d: run }, null);
  const sink = { records: [] as readonly string[] };
  const textless = buildIfc(doc, '1970-01-01T00:00:00', 'IFC4', { ...OPTIONS, s3d: run }, null, sink);
  expect(textless.ifc).toBe('');
  expect(textless.entityCount).toBe(text.entityCount);
  const file = stepFileOfRecords('IFC4', sink.records);
  const plain = (entities: Iterable<StepEntity>): Array<{ id: number; type: string; args: StepValue[] }> =>
    [...entities].map(({ id, type, args }) => ({ id, type, args }));
  expect(plain(file.entities.values())).toEqual(plain(readStep(text.ifc).entities.values()));
  expect(file.errors).toEqual([]);
  return { fromText: ifcFacts(text.ifc), fromRecords: ifcFactsOf(file), entities: file.entities.size };
}

describe('IfcFacts from the writer records', () => {
  it.each([
    ['reference document', referenceDocument],
    ['classified document', classifiedDocument],
    ['routed pump to vessel', () => routedPumpToVessel().doc],
  ])('equal the facts of the parsed text: %s', (_name, make) => {
    const made = make();
    const doc = made.plant?.s3d ? made : apply(made, 'set_s3d_profile', { profile: {} });
    const { fromText, fromRecords, entities } = bothFacts(doc);
    expect(entities).toBeGreaterThan(40);
    expect(fromRecords).toEqual(fromText);
    expect(fromRecords.products.length).toBeGreaterThan(0);
  });
});
