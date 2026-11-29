/** A small drawing of reference geometry for dimension export tests: points, lines and a circle, with a helper that adds dimensions through `add_dimension`. */
import { type CadDocument, type Entity, createEmptyDocument } from '@core/model/types';
import { execute } from '@core/commands/registry';

const entity = (geometry: Record<string, unknown>): Entity =>
  ({ position: [0, 0, 0], rotation: [0, 0, 0], layerId: 'layer-default', color: '#000000', ...geometry }) as unknown as Entity;

/** Points p1 (0,0), p2 (10,4), p3 (3,10); lines l1 (0,0)-(10,0) and l2 (0,0)-(0,10); circle c1 centre (20,20) radius 5. */
export function referenceDoc(): CadDocument {
  const list = [
    entity({ id: 'p1', kind: 'point' }),
    entity({ id: 'p2', kind: 'point', position: [10, 4, 0] }),
    entity({ id: 'p3', kind: 'point', position: [3, 10, 0] }),
    entity({ id: 'c1', kind: 'circle', center: [20, 20], radius: 5 }),
    entity({ id: 'l1', kind: 'line', start: [0, 0], end: [10, 0] }),
    entity({ id: 'l2', kind: 'line', start: [0, 0], end: [0, 10] }),
  ];
  const base = createEmptyDocument();
  return { ...base, entities: Object.fromEntries(list.map((e) => [e.id, e])), order: list.map((e) => e.id) };
}

/** The document with one more dimension (`add_dimension` params) and its id. */
export function withDimension(doc: CadDocument, params: object): { doc: CadDocument; id: string } {
  const result = execute(doc, 'add_dimension', params);
  if (result.affected.length !== 1) throw new Error(`add_dimension failed: ${result.summary}`);
  return { doc: result.document, id: result.affected[0] as string };
}
