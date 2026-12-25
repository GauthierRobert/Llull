// Changing a support, load or thermal condition that exists: what the pick bar shows for it, and the commands Save sends. Pure.
// Without a newly picked face the condition stays where it is; the ones the bar cannot express (moments, imposed displacements, tables)
// are edited in their command form.

import type { AnalysisCase, FeaConstraint, FeaLoad } from '@core/model/analysis';
import type { FeaTarget } from '@core/model/feaTarget';
import type { ThermalBcRecord } from '@core/model/thermalBc';
import type { Vec3 } from '@core/model/types';
import {
  AXIS,
  conditionActions,
  conditionProblem,
  GRAVITY,
  THERMAL_UNIT,
  type ConditionDraft,
  type PickedFace,
  type PickPurpose,
} from './pickedConditions';
import type { CommandAction } from './studyMaterials';

/** The draft the bar opens with; null = this condition needs its form. */
export function draftOf(study: AnalysisCase, purpose: PickPurpose, id: string): Partial<ConditionDraft> | null {
  if (purpose === 'support') return supportDraft(study, study.constraints[id]);
  if (purpose === 'load') return loadDraft(study, study.loads[id]);
  return thermalDraft(study.thermal?.bcs[id]);
}

/** On a solid a pinned face cannot turn: only shells and beams have a real pin. */
export const canPin = (study: AnalysisCase): boolean => Object.values(study.parts).some(({ kind }) => kind === 'shell' || kind === 'beam');

function supportDraft(study: AnalysisCase, constraint: FeaConstraint | undefined): Partial<ConditionDraft> | null {
  if (constraint === undefined || constraint.kind === 'displacement') return null;
  return { support: constraint.kind === 'pinned' && !canPin(study) ? 'fixed' : constraint.kind };
}

function loadDraft(study: AnalysisCase, load: FeaLoad | undefined): Partial<ConditionDraft> | null {
  if (load === undefined || load.referencePoint !== undefined) return null;
  if (load.kind === 'pressure')
    return load.magnitude === undefined || load.magnitude <= 0 ? null : { load: 'pressure', amount: load.magnitude };
  if (load.kind === 'gravity') {
    const [x, y, z] = load.vector ?? [0, 0, 0];
    // The bar knows one weight: standard gravity, down.
    return x === 0 && y === 0 && Math.abs(z / GRAVITY[study.unitSystem] + 1) < 1e-3 ? { load: 'gravity' } : null;
  }
  if (load.kind !== 'force' || load.vector === undefined) return null;
  const { vector } = load;
  const amount = Math.hypot(...vector);
  if (amount === 0) return null;
  const direction = AXIS_NAMES.find((name) => AXIS[name].every((c, i) => Math.abs(c - (vector[i] ?? 0) / amount) < 1e-9));
  return { load: 'force', amount: Number(amount.toPrecision(10)), direction: direction ?? 'keep' };
}

const AXIS_NAMES = ['+x', '-x', '+y', '-y', '+z', '-z'] as const;

function thermalDraft(record: ThermalBcRecord | undefined): Partial<ConditionDraft> | null {
  if (record === undefined || record.amplitude !== undefined) return null;
  const { bc } = record;
  if (bc.kind === 'temperature' || bc.kind === 'surface_flux')
    return bc.value.unit === THERMAL_UNIT[bc.kind] ? { thermal: bc.kind, amount: bc.value.value } : null;
  if (bc.kind !== 'film' || 'table' in bc.filmCoefficient) return null;
  if (bc.filmCoefficient.unit !== THERMAL_UNIT.film || bc.sinkTemperature.unit !== 'degC') return null;
  return { thermal: 'film', amount: bc.filmCoefficient.value, ambient: bc.sinkTemperature.value };
}

/** Where a condition acts now, as the params of an adding command. */
function targetParams(target: FeaTarget | undefined): Record<string, unknown> {
  if (target === undefined) return {};
  const { faceNames, ...place } = target;
  return { target: place, ...(faceNames === undefined ? {} : { faceNames }) };
}

interface Existing {
  readonly kind: string;
  readonly name: string;
  readonly target: FeaTarget | undefined;
  /** What an adding command must repeat to keep the condition the same. */
  readonly keep: Record<string, unknown>;
}

function existingOf(study: AnalysisCase, purpose: PickPurpose, id: string): Existing | null {
  if (purpose === 'support') {
    const constraint = study.constraints[id];
    return constraint === undefined ? null : { kind: constraint.kind, name: constraint.name, target: constraint.target, keep: {} };
  }
  if (purpose === 'load') {
    const load = study.loads[id];
    if (load === undefined) return null;
    return { kind: load.kind, name: load.name, target: load.target, keep: { loadCase: load.loadCase, category: load.category } };
  }
  const record = study.thermal?.bcs[id];
  if (record === undefined || record.bc.kind === 'heat_generation') return null;
  return { kind: record.bc.kind, name: record.name, target: record.bc.target, keep: {} };
}

const chosenKind = (purpose: PickPurpose, draft: ConditionDraft): string =>
  purpose === 'support' ? draft.support : purpose === 'load' ? draft.load : draft.thermal;

const UPDATE = {
  support: { command: 'update_fea_constraint', key: 'constraintId' },
  load: { command: 'update_fea_load', key: 'loadId' },
  thermal: { command: 'update_thermal_bc', key: 'bcId' },
} as const satisfies Record<PickPurpose, { command: string; key: string }>;

/** Unit direction a "keep" force has now. */
function keptVector(study: AnalysisCase, id: string): Vec3 {
  const vector = study.loads[id]?.vector ?? [0, 0, -1];
  const length = Math.hypot(...vector);
  return length > 0 ? [vector[0] / length, vector[1] / length, vector[2] / length] : [0, 0, -1];
}

/** The place of the condition as one picked face, so an unmoved condition goes through the same builder as a new one. */
const standIn = (entityId: string): PickedFace => ({ entityId, point: [0, 0, 0], normal: [0, 0, 1], area: 1, region: [] });

/**
 * One changed condition keeps its id (an update); another kind, or faces that need several records, replaces it under the same name.
 */
export function editActions(
  study: AnalysisCase,
  purpose: PickPurpose,
  id: string,
  faces: readonly PickedFace[],
  draft: ConditionDraft,
): CommandAction[] {
  const existing = existingOf(study, purpose, id);
  if (existing === null) return [];
  const moved = faces.length > 0;
  const place = existing.target === undefined ? [] : [standIn(existing.target.entityId)];
  const built = conditionActions(study, purpose, moved ? faces : place, draft, keptVector(study, id));
  const [first] = built;
  if (first === undefined) return [];
  const withPlace = (params: Record<string, unknown>): Record<string, unknown> =>
    moved || !('target' in params) ? params : { ...params, ...targetParams(existing.target) };
  const sameKind = chosenKind(purpose, draft) === existing.kind;
  if (sameKind && built.length === 1) {
    const { kind: _kind, name: _name, target, source: _source, ...values } = first.params;
    const { command, key } = UPDATE[purpose];
    return [{ command, params: { ...values, [key]: id, ...(moved && target !== undefined ? { target } : {}) } }];
  }
  return [
    { command: 'delete_analysis_item', params: { analysisId: study.id, itemId: id } },
    ...built.map((action, index) => ({
      command: action.command,
      params: {
        ...withPlace(action.params),
        ...existing.keep,
        ...(sameKind ? { name: index === 0 ? existing.name : `${existing.name} (${index + 1})` } : {}),
      },
    })),
  ];
}

/** What still keeps the change from being saved; null when it can be. */
export function editProblem(
  study: AnalysisCase,
  purpose: PickPurpose,
  id: string,
  faces: readonly PickedFace[],
  draft: ConditionDraft,
): string | null {
  const target = existingOf(study, purpose, id)?.target;
  if (faces.length > 0 || target === undefined) return conditionProblem(purpose, faces, draft);
  const perFace = purpose === 'load' && draft.load === 'force' && (draft.direction === 'into' || draft.direction === 'out');
  if (perFace) return 'Click the face the force follows.';
  return conditionProblem(purpose, [standIn(target.entityId)], draft);
}
