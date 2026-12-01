/**
 * Derived display bodies of containment runs (L8): one read-only mesh per segment and bend, ids kept in `run.entityIds`, omitted from saved files and
 * re-derived on load and after a spec edit (`reconcile`). A run that does not derive is marked `broken` and has no bodies.
 */

import type { CadDocument, Entity } from '@core/model/types';
import { isSelectableRef } from '@core/geometry/instanceArrays';
import { ensureLayerIds } from '../../../shared/derived';
import { getElectrical, withElectrical, type ContainmentRun } from '../model';
import { ELECTRICAL_LAYER_COLORS, runEntities } from './entities';
import { runGeometry } from './runGeometry';

interface RunState {
  readonly entities: Entity[];
  readonly broken?: { readonly code: string; readonly reason: string };
}

function stateOf(doc: CadDocument, run: ContainmentRun): RunState {
  try {
    const spec = getElectrical(doc).specs[run.specId];
    if (spec === undefined)
      return { entities: [], broken: { code: 'ELC_SPEC_UNKNOWN', reason: `spec ${run.specId} is not in the document` } };
    const geometry = runGeometry(run, spec);
    if (!geometry.ok) return { entities: [], broken: { code: geometry.code, reason: geometry.reason } };
    return { entities: runEntities(run, spec, geometry) };
  } catch {
    return { entities: [], broken: { code: 'ELC_ROUTE_INVALID', reason: 'the run data could not be read' } };
  }
}

const sameBroken = (a: ContainmentRun['broken'], b: ContainmentRun['broken']): boolean => a?.code === b?.code && a?.reason === b?.reason;

/** `doc` with the bodies of run `runId` rebuilt (old ones removed, draw order kept for survivors), `entityIds` and the `broken` mark updated. */
export function withRunEntities(doc: CadDocument, runId: string): CadDocument {
  const electrical = getElectrical(doc);
  const run = electrical.runs[runId];
  if (run === undefined) return doc;
  const stale = new Set(run.entityIds);
  const state = stateOf(doc, run);
  const kept = new Set(state.entities.map((entity) => entity.id));
  const entities: Record<string, Entity> = {};
  for (const [id, entity] of Object.entries(doc.entities)) if (!stale.has(id)) entities[id] = entity;
  const order = doc.order.filter((id) => !stale.has(id) || kept.has(id));
  for (const entity of state.entities) {
    entities[entity.id] = entity;
    if (!stale.has(entity.id)) order.push(entity.id);
  }
  const { layers, layerOrder } = ensureLayerIds(
    doc.layers,
    doc.layerOrder,
    new Set(state.entities.map((entity) => entity.layerId)),
    ELECTRICAL_LAYER_COLORS,
  );
  const { broken: previousMark, ...rest } = run;
  void previousMark;
  const updated: ContainmentRun = {
    ...rest,
    entityIds: state.entities.map((entity) => entity.id),
    ...(state.broken === undefined ? {} : { broken: state.broken }),
  };
  const unchanged = sameBroken(run.broken, state.broken) && JSON.stringify(run.entityIds) === JSON.stringify(updated.entityIds);
  return {
    ...withElectrical(
      {
        ...doc,
        entities,
        order,
        layers,
        layerOrder,
        selection: doc.selection.filter((id) => isSelectableRef({ entities, instanceArrays: doc.instanceArrays }, id)),
      },
      { ...electrical, runs: unchanged ? electrical.runs : { ...electrical.runs, [runId]: updated } },
    ),
  };
}

/** `doc` without run `runId` and without its bodies (the run's cable paths are re-validated by the caller). */
export function withoutRunEntities(doc: CadDocument, runId: string): CadDocument {
  const electrical = getElectrical(doc);
  const run = electrical.runs[runId];
  if (run === undefined) return doc;
  const stale = new Set(run.entityIds);
  const entities: Record<string, Entity> = {};
  for (const [id, entity] of Object.entries(doc.entities)) if (!stale.has(id)) entities[id] = entity;
  const { [runId]: removed, ...runs } = electrical.runs;
  void removed;
  return withElectrical(
    { ...doc, entities, order: doc.order.filter((id) => !stale.has(id)), selection: doc.selection.filter((id) => !stale.has(id)) },
    { ...electrical, runs, runOrder: electrical.runOrder.filter((id) => id !== runId) },
  );
}
