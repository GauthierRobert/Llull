/**
 * Derived display bodies of duct runs (L8): read-only meshes per run (with its components and terminals), ids kept in `run.entityIds`, omitted from saved
 * files and re-derived on load and after a spec edit. A run that does not derive is marked `broken` and has no bodies.
 */

import { own, ownValues } from '../../shared/own';
import type { CadDocument, Entity } from '@core/model/types';
import { isSelectableRef } from '@core/geometry/instanceArrays';
import { ensureLayerIds } from '../../../shared/derived';
import { getHvac, withHvac, type AirTerminal, type DuctRun, type HvacComponent, type HvacSlice } from '../model';
import { HVAC_LAYER_COLORS, displaySection, runEntities } from './entities';
import { ductGeometry } from './geometry';

interface RunState {
  readonly entities: Entity[];
  readonly broken?: { readonly code: string; readonly reason: string };
}

const componentsOf = (hvac: HvacSlice, runId: string): HvacComponent[] =>
  ownValues(hvac.components, hvac.componentOrder).filter((component) => component.runId === runId);

const terminalsOf = (hvac: HvacSlice, runId: string): AirTerminal[] =>
  ownValues(hvac.terminals, hvac.terminalOrder).filter((terminal) => terminal.runId === runId);

function stateOf(hvac: HvacSlice, run: DuctRun): RunState {
  try {
    const spec = own(hvac.specs, run.specId);
    if (spec === undefined)
      return { entities: [], broken: { code: 'HVC_SPEC_UNKNOWN', reason: `spec ${run.specId} is not in the document` } };
    const geometry = ductGeometry(run, spec);
    if (!geometry.ok) return { entities: [], broken: { code: geometry.code, reason: geometry.reason } };
    const section = displaySection(run, spec);
    if (section === null)
      return {
        entities: [],
        broken: { code: 'HVC_SIZE_NOT_IN_SPEC', reason: `spec ${spec.id} has no ${run.shape} size to draw the run with` },
      };
    return { entities: runEntities(run, section, geometry, componentsOf(hvac, run.id), terminalsOf(hvac, run.id)) };
  } catch {
    return { entities: [], broken: { code: 'HVC_ROUTE_INVALID', reason: 'the run data could not be read' } };
  }
}

/** The entity record with the derived bodies last, in run order: the key order a reload derives (so a split and a reload serialize alike). */
function canonicalEntities(entities: Record<string, Entity>, hvac: HvacSlice): Record<string, Entity> {
  const derived = hvac.runOrder.flatMap((id) => own(hvac.runs, id)?.entityIds ?? []).filter((id) => own(entities, id) !== undefined);
  const derivedSet = new Set(derived);
  const result: Record<string, Entity> = {};
  for (const [id, entity] of Object.entries(entities)) if (!derivedSet.has(id)) result[id] = entity;
  for (const id of derived) {
    const entity = own(entities, id);
    if (entity !== undefined) result[id] = entity;
  }
  return result;
}

/** `doc` with the bodies of run `runId` rebuilt (old ones removed, draw order kept for survivors), `entityIds` and the `broken` mark updated. */
export function withDuctEntities(doc: CadDocument, runId: string): CadDocument {
  const hvac = getHvac(doc);
  const run = own(hvac.runs, runId);
  if (run === undefined) return doc;
  const stale = new Set(run.entityIds);
  const state = stateOf(hvac, run);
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
    HVAC_LAYER_COLORS,
  );
  const { broken: previous, ...rest } = run;
  void previous;
  const updated: DuctRun = {
    ...rest,
    entityIds: state.entities.map((entity) => entity.id),
    ...(state.broken === undefined ? {} : { broken: state.broken }),
  };
  const nextHvac = { ...hvac, runs: { ...hvac.runs, [runId]: updated } };
  const canonical = canonicalEntities(entities, nextHvac);
  return withHvac(
    {
      ...doc,
      entities: canonical,
      order,
      layers,
      layerOrder,
      selection: doc.selection.filter((id) => isSelectableRef({ entities: canonical, instanceArrays: doc.instanceArrays }, id)),
    },
    nextHvac,
  );
}

/** `doc` with the bodies of every run in `runIds` rebuilt. */
export const withDuctsEntities = (doc: CadDocument, runIds: Iterable<string>): CadDocument => [...runIds].reduce(withDuctEntities, doc);
