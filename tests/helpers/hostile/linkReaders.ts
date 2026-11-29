/** Hostile-input table: the document `link_document` / `refresh_link` read (RV1 RV-M5), an untrusted .llull file given as text. */
import { execute } from '@core/commands/registry';
import { serializeDocument } from '@core/commands/persistence/serialization';
import { newEntity } from '@core/commands/entity/newEntity';
import { instanceEntity } from '@core/commands/assembly/assemblies';
import { createEmptyDocument, type CadDocument, type Entity } from '@core/model/types';
import { sourceDocument } from '../linkSource';
import { asText, type HostileReader } from './types';

const host = (): CadDocument => ({ ...createEmptyDocument(), units: 'm' });

/** A host that already links a small document (`refresh_link` needs a link to refresh). */
const linkedHost = (): { doc: CadDocument; linkId: string } => {
  const result = execute(host(), 'link_document', { name: 'Seed', text: serializeDocument(sourceDocument(1)) });
  return { doc: result.document, linkId: (result.data as { linkId: string }).linkId };
};

/** A source whose one asset-backed mesh claims `claimed` full-resolution triangles (the document is untrusted: the claim must never size a buffer). */
const inflatedAsset = (claimed: number): string => {
  const mesh = newEntity(
    'mesh',
    'big',
    {
      mesh: { positions: [0, 0, 0, 1, 0, 0, 0, 1, 0], indices: [0, 1, 2] },
      asset: { key: 'c'.repeat(64), triangles: claimed, vertices: 3, bounds: { min: [0, 0, 0], max: [1, 1, 0] } },
    },
    [0, 0, 0],
    '#336699',
  );
  return serializeDocument({ ...host(), entities: { big: mesh }, order: ['big'] });
};

/** A source whose components nest instances `depth` levels, `fan` instances each (the leaves multiply as fan^depth). */
const nestedInstances = (depth: number, fan: number): string => {
  const box = Object.values(sourceDocument(1).entities).find((entity) => entity.kind === 'box') as Entity;
  const components: CadDocument['components'] = { c0: { id: 'c0', name: 'c0', entities: { [box.id]: box }, order: [box.id] } };
  for (let level = 1; level <= depth; level += 1) {
    const instances = Array.from({ length: fan }, (_, k) => instanceEntity(`i${level}.${k}`, `c${level - 1}`, [k, 0, 0], [0, 0, 0]));
    components[`c${level}`] = {
      id: `c${level}`,
      name: `c${level}`,
      entities: Object.fromEntries(instances.map((instance) => [instance.id, instance])),
      order: instances.map((instance) => instance.id),
    };
  }
  const top = instanceEntity('top', `c${depth}`, [0, 0, 0], [0, 0, 0]);
  return serializeDocument({ ...host(), components, entities: { top }, order: ['top'] });
};

const linked = (result: unknown): boolean => (result as { affected: string[] }).affected.length === 1;

export const LINK_READERS: readonly HostileReader[] = [
  {
    name: 'link: link_document (execute, .llull text)',
    covers: ['link_document'],
    input: 'text',
    build: (records) => serializeDocument(sourceDocument(records)),
    read: (input) => execute(host(), 'link_document', { name: 'Plant', text: asText(input) }),
    accepts: linked,
    maxRecords: 1 << 10,
    extra: [
      { name: 'asset-backed mesh claiming 4e9 triangles', input: () => inflatedAsset(4_000_000_000) },
      { name: 'asset-backed mesh claiming an unsafe triangle count', input: () => inflatedAsset(1e300) },
      { name: 'instances that expand past the leaf limit', input: () => nestedInstances(11, 3) },
    ],
  },
  {
    name: 'link: refresh_link (execute, .llull text)',
    covers: ['refresh_link'],
    input: 'text',
    build: (records) => serializeDocument(sourceDocument(records)),
    read: (input) => {
      const { doc, linkId } = linkedHost();
      return execute(doc, 'refresh_link', { linkId, text: asText(input) });
    },
    accepts: linked,
    maxRecords: 1 << 10,
    extra: [
      { name: 'asset-backed mesh claiming 4e9 triangles', input: () => inflatedAsset(4_000_000_000) },
      { name: 'instances that expand past the leaf limit', input: () => nestedInstances(11, 3) },
    ],
  },
];
