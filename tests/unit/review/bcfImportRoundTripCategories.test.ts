/**
 * Plant 08 DAT-VIS-FU3 / 09 §12.22: export_bcf -> import_bcf round trip per category. Each group (equipment + nozzles, legacy pipe, moment
 * connection, routed pipe parts, steel member) is exported alone with every AuthoringToolId replaced, so only the IfcGuid names the entity; the import
 * resolves the same entities. An element dropped by plant.scope keeps its full-export GlobalId (R5).
 */
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { uint8ArrayToBase64 } from '@lib/base64';
import { readStep, stepString } from '@lib/stepRead';
import { zipStore, type ZipEntry } from '@lib/zip';
import { unzip } from '@lib/zipRead';
import type { CadDocument } from '@core/model/types';
import { apply, data } from '../../helpers/commandAssertions';
import { scDat02Document } from '../plant/data/dataFixtures';

const CAMERA = { projection: 'perspective', eye: [0, -8000, 3000], direction: [0, 1, -0.3], fovDeg: 50 };
type Schema = 'IFC4' | 'IFC4X3_ADD2';

function fixture(): CadDocument {
  let doc = scDat02Document();
  const add = (params: Record<string, unknown>): void => {
    doc = apply(doc, 'add_steel_member', params);
  };
  add({ profile: 'HEA300', role: 'column', start: [30000, 0, 0], end: [30000, 0, 6000] });
  add({ profile: 'IPE400', role: 'rafter', start: [30000, 0, 6000], end: [36000, 0, 6600] });
  doc = apply(doc, 'add_moment_connections', {});
  doc = apply(doc, 'add_box', { size: [10, 10, 10] });
  const box = doc.order.at(-1) as string;
  const building = doc.building;
  if (building === undefined) throw new Error('no building');
  const first = Object.values(building.elements)[0];
  const pipe = {
    id: 'pipe-9',
    mark: 'PIPE9',
    label: 'pipe',
    category: 'pipe',
    levelId: first !== undefined && 'levelId' in first ? first.levelId : 'level-1',
    entityIds: [box],
    points: [
      [0, 0, 0],
      [1000, 0, 0],
      [1000, 1000, 0],
    ],
    diameter: 100,
    service: 'water',
    material: 'steel',
  };
  return {
    ...doc,
    building: { ...building, elements: { ...building.elements, 'pipe-9': pipe }, elementOrder: [...building.elementOrder, 'pipe-9'] },
  } as unknown as CadDocument;
}

const entitiesOf = (doc: CadDocument, category: string): string[] =>
  Object.values(doc.building?.elements ?? {})
    .filter((element) => element.category === category)
    .flatMap((element) => element.entityIds);

const routedEntities = (doc: CadDocument): string[] => Object.values(doc.plant?.piping?.entityIds ?? {}).flat();

function scrambledBcf(doc: CadDocument, entityIds: string[], schema: Schema): { bcf: string; unmapped: string[] } {
  const withView = apply(doc, 'save_viewpoint', { name: 'v', camera: CAMERA });
  const issue = apply(withView, 'create_review_issue', { title: 'Group', viewpointIds: ['vp-1'], entityIds });
  const exported = data<{ base64: string; warnings: Array<{ code: string; ids: string[] }> }>(issue, 'export_bcf', {
    snapshots: false,
    ifcSchema: schema,
  });
  const entries: ZipEntry[] = unzip(Buffer.from(exported.base64, 'base64')).map((entry) =>
    entry.name.endsWith('.bcfv')
      ? {
          name: entry.name,
          data: new TextEncoder().encode(
            new TextDecoder()
              .decode(entry.data)
              .replace(/<AuthoringToolId>([^<]*)<\/AuthoringToolId>/g, '<AuthoringToolId>gone-$1</AuthoringToolId>'),
          ),
        }
      : { name: entry.name, data: entry.data },
  );
  const unmapped = exported.warnings.flatMap((warning) => (warning.code === 'VIS_BCF_GUID_UNMAPPED' ? warning.ids : []));
  return { bcf: uint8ArrayToBase64(zipStore(entries)), unmapped };
}

describe('export_bcf -> import_bcf round trip per category', () => {
  const doc = fixture();
  const groups: Array<[string, string[]]> = [
    ['equipment (and its nozzles)', entitiesOf(doc, 'equipment')],
    ['legacy pipe', entitiesOf(doc, 'pipe')],
    ['moment connection', entitiesOf(doc, 'connection')],
    ['steel member', entitiesOf(doc, 'member')],
    ['routed pipe parts', routedEntities(doc)],
  ];

  it.each(groups.flatMap(([name, ids]) => (['IFC4', 'IFC4X3_ADD2'] as const).map((schema) => [name, ids, schema] as const)))(
    '%s, %s: resolved by IfcGuid alone',
    (_name, ids, schema) => {
      expect(ids.length).toBeGreaterThan(0);
      const { bcf, unmapped } = scrambledBcf(doc, ids, schema);
      const resolvable = [...new Set(ids.filter((id) => !unmapped.includes(id)))].sort();
      expect(resolvable.length).toBeGreaterThan(0);
      const result = execute(doc, 'import_bcf', { bcf });
      expect(result.rejected).toBeUndefined();
      expect([...(result.document.review?.viewpoints['vp-1']?.selection ?? [])].sort()).toEqual(resolvable);
      expect((result.data as { unresolvedGuids: string[] }).unresolvedGuids).toEqual([]);
    },
  );

  it('a foreign document resolves nothing and names every GlobalId (none dropped silently)', () => {
    const ids = entitiesOf(doc, 'connection');
    const { bcf } = scrambledBcf(doc, ids, 'IFC4');
    const foreign = execute(scDat02Document(), 'import_bcf', { bcf });
    const imported = foreign.data as { unresolvedGuids: string[] };
    expect(imported.unresolvedGuids.length).toBeGreaterThan(0);
    expect(foreign.document.review?.viewpoints['vp-1']?.selection ?? []).toEqual([]);
  });

  it('an element dropped by plant.scope keeps the GlobalId of the full export and round-trips', () => {
    const member = entitiesOf(doc, 'member')[0] as string;
    const ifcOf = (params: Record<string, unknown>): Set<string> =>
      new Set(
        [
          ...readStep(data<{ ifc: string }>(doc, 'export_ifc', { timestamp: '2026-01-01T00:00:00', ...params }).ifc).entities.values(),
        ].flatMap((entity) => stepString(entity.args[0] as string) ?? []),
      );
    const full = ifcOf({});
    const scoped = ifcOf({ plant: { scope: 'S1' } });
    const guid = /IfcGuid="([^"]+)"/.exec(
      new TextDecoder().decode(
        unzip(
          Buffer.from(
            data<{ base64: string }>(
              apply(apply(doc, 'save_viewpoint', { name: 'v', camera: CAMERA }), 'create_review_issue', {
                title: 'M',
                viewpointIds: ['vp-1'],
                entityIds: [member],
              }),
              'export_bcf',
              { snapshots: false },
            ).base64,
            'base64',
          ),
        ).find((entry) => entry.name.endsWith('.bcfv'))?.data ?? new Uint8Array(),
      ),
    )?.[1] as string;
    expect(full.has(guid)).toBe(true);
    expect(scoped.has(guid)).toBe(false);
    const { bcf } = scrambledBcf(doc, [member], 'IFC4');
    expect(execute(doc, 'import_bcf', { bcf }).document.review?.viewpoints['vp-1']?.selection).toEqual([member]);
  });
});
