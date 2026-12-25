// Turns picked faces plus a few plain choices (held how, how much, which way) into the analysis commands. Pure: the pick bar gathers,
// `build_project` applies, and one Undo takes the whole condition back.

import type { AnalysisCase, UnitSystem } from '@core/model/analysis';
import type { Vec3 } from '@core/model/types';
import type { CommandAction } from './studyMaterials';

export type PickPurpose = 'support' | 'load' | 'thermal';

/** One face of a part of the study. */
export interface PickedFace {
  readonly entityId: string;
  /** Well inside the face: what the mesher resolves the face from. */
  readonly point: Vec3;
  /** Outward unit normal. */
  readonly normal: Vec3;
  readonly area: number;
  /** Triangle indices of the face (highlight, and clicking it again removes it). */
  readonly region: readonly number[];
}

export type SupportKind = 'fixed' | 'pinned' | 'symmetry';
export type LoadKind = 'force' | 'pressure' | 'gravity';
export type ThermalKind = 'temperature' | 'film' | 'surface_flux';
export type LoadDirection = 'into' | 'out' | '+x' | '-x' | '+y' | '-y' | '+z' | '-z' | 'keep';

export interface ConditionDraft {
  readonly support: SupportKind;
  readonly load: LoadKind;
  readonly direction: LoadDirection;
  readonly thermal: ThermalKind;
  /** Force, pressure, temperature, film coefficient or heat flux, in the unit of `amountUnit`. */
  readonly amount: number;
  /** Air temperature of a convection condition, °C. */
  readonly ambient: number;
}

export const AXIS: Readonly<Record<Exclude<LoadDirection, 'into' | 'out' | 'keep'>, Vec3>> = {
  '+x': [1, 0, 0],
  '-x': [-1, 0, 0],
  '+y': [0, 1, 0],
  '-y': [0, -1, 0],
  '+z': [0, 0, 1],
  '-z': [0, 0, -1],
};

/** Standard gravity in the units of the case. */
export const GRAVITY: Readonly<Record<UnitSystem, number>> = { 'N-mm-t-s': 9806.65, 'N-m-kg-s': 9.80665, 'lbf-in-slinch-s': 386.089 };

export const THERMAL_UNIT: Readonly<Record<ThermalKind, string>> = { temperature: 'degC', film: 'W/(m^2*K)', surface_flux: 'W/m^2' };

/** Unit shown beside the amount. */
export function amountUnit(purpose: PickPurpose, draft: ConditionDraft, unitSystem: UnitSystem): string {
  if (purpose === 'thermal') return { temperature: '°C', film: 'W/(m²·K)', surface_flux: 'W/m²' }[draft.thermal];
  if (draft.load === 'pressure') return { 'N-mm-t-s': 'MPa', 'N-m-kg-s': 'Pa', 'lbf-in-slinch-s': 'psi' }[unitSystem];
  return unitSystem === 'lbf-in-slinch-s' ? 'lbf' : 'N';
}

/** Way the load acts on one face; `kept` = the direction a load being edited has now. */
export function loadVectorOn(face: Pick<PickedFace, 'normal'>, direction: LoadDirection, kept: Vec3 = [0, 0, -1]): Vec3 {
  if (direction === 'keep') return kept;
  if (direction !== 'into' && direction !== 'out') return AXIS[direction];
  const sign = direction === 'into' ? -1 : 1;
  return [sign * face.normal[0], sign * face.normal[1], sign * face.normal[2]];
}

const scaled = (v: Vec3, factor: number): Vec3 => [v[0] * factor, v[1] * factor, v[2] * factor];

/** The faces of each part: a target names one part. */
function byPart(faces: readonly PickedFace[]): [string, PickedFace[]][] {
  const parts = new Map<string, PickedFace[]>();
  for (const face of faces) parts.set(face.entityId, [...(parts.get(face.entityId) ?? []), face]);
  return [...parts];
}

const areaOf = (faces: readonly PickedFace[]): number => faces.reduce((sum, face) => sum + face.area, 0);

const targetOf = (entityId: string, faces: readonly PickedFace[]): Record<string, unknown> => ({
  entityId,
  facesNear: faces.map((face) => [...face.point]),
});

/** "Support 2": the next free number of its kind. */
const numbered = (label: string, existing: number, offset: number): string => `${label} ${existing + offset + 1}`;

const SUPPORT_LABEL: Readonly<Record<SupportKind, string>> = { fixed: 'Fixed', pinned: 'Pinned', symmetry: 'Symmetry' };

function supportActions(study: AnalysisCase, faces: readonly PickedFace[], draft: ConditionDraft): CommandAction[] {
  return byPart(faces).map(([entityId, group], index) => ({
    command: 'add_fea_constraint',
    params: {
      analysisId: study.id,
      name: numbered(SUPPORT_LABEL[draft.support], study.constraintOrder.length, index),
      kind: draft.support,
      target: targetOf(entityId, group),
    },
  }));
}

function loadActions(study: AnalysisCase, faces: readonly PickedFace[], draft: ConditionDraft, kept: Vec3 | undefined): CommandAction[] {
  const add = (label: string, index: number, params: Record<string, unknown>): CommandAction => ({
    command: 'add_fea_load',
    params: { analysisId: study.id, name: numbered(label, study.loadOrder.length, index), kind: draft.load, ...params },
  });
  if (draft.load === 'gravity') return [add('Own weight', 0, { vector: scaled([0, 0, -1], GRAVITY[study.unitSystem]) })];
  if (draft.load === 'pressure') {
    return byPart(faces).map(([entityId, group], index) =>
      add('Pressure', index, { magnitude: draft.amount, target: targetOf(entityId, group) }),
    );
  }
  // The amount is the total: each group carries its share by area. "Into the face" differs per face, so each face is its own load.
  const total = areaOf(faces);
  const perFace = draft.direction === 'into' || draft.direction === 'out';
  const groups = perFace ? faces.map((face): [string, PickedFace[]] => [face.entityId, [face]]) : byPart(faces);
  return groups.flatMap(([entityId, group], index) => {
    const [first] = group;
    if (first === undefined) return [];
    const share = total > 0 ? areaOf(group) / total : 1 / groups.length;
    const vector = scaled(loadVectorOn(first, draft.direction, kept), draft.amount * share);
    return [add('Force', index, { vector, target: targetOf(entityId, group) })];
  });
}

const THERMAL_LABEL: Readonly<Record<ThermalKind, string>> = {
  temperature: 'Temperature',
  film: 'Air cooling',
  surface_flux: 'Heat input',
};

function thermalActions(study: AnalysisCase, faces: readonly PickedFace[], draft: ConditionDraft): CommandAction[] {
  const existing = Object.keys(study.thermal?.bcs ?? {}).length;
  const unit = THERMAL_UNIT[draft.thermal];
  const values =
    draft.thermal === 'film'
      ? {
          filmCoefficient: { value: draft.amount, unit },
          sinkTemperature: { value: draft.ambient, unit: 'degC' },
          source: { citation: 'Entered by the user in the study set-up' },
        }
      : { value: draft.amount, unit };
  return byPart(faces).map(([entityId, group], index) => ({
    command: 'add_thermal_bc',
    params: {
      analysisId: study.id,
      name: numbered(THERMAL_LABEL[draft.thermal], existing, index),
      kind: draft.thermal,
      ...values,
      target: targetOf(entityId, group),
    },
  }));
}

export function conditionActions(
  study: AnalysisCase,
  purpose: PickPurpose,
  faces: readonly PickedFace[],
  draft: ConditionDraft,
  kept?: Vec3,
): CommandAction[] {
  if (purpose === 'support') return supportActions(study, faces, draft);
  return purpose === 'load' ? loadActions(study, faces, draft, kept) : thermalActions(study, faces, draft);
}

/** A nonlinear study runs in steps. The first load gets the two that answer "does it stay bent?": push, then let go. `LC1` is the
 * load case a picked load goes to. */
function pushAndLetGo(study: AnalysisCase): CommandAction[] {
  if (study.nonlinear === undefined || study.nonlinear.stepOrder.length > 0) return [];
  const control = { kind: 'load', initialIncrement: 0.1, minIncrement: 1e-5, maxIncrement: 0.2, maxIncrements: 200 };
  return (['push', 'let go'] as const).map((name) => ({
    command: 'add_analysis_step',
    params: { analysisId: study.id, name, multipliers: { LC1: name === 'push' ? 1 : 0 }, control },
  }));
}

/** A condition that is new to the study, with what its first load brings along. */
export const newConditionActions = (
  study: AnalysisCase,
  purpose: PickPurpose,
  faces: readonly PickedFace[],
  draft: ConditionDraft,
): CommandAction[] => [...conditionActions(study, purpose, faces, draft), ...(purpose === 'load' ? pushAndLetGo(study) : [])];

/** What still keeps the condition from being added, in plain words; null when it can be. */
export function conditionProblem(purpose: PickPurpose, faces: readonly PickedFace[], draft: ConditionDraft): string | null {
  if (purpose === 'load' && draft.load === 'gravity') return null;
  if (faces.length === 0) return 'Click a face of the part.';
  if (purpose === 'support') return null;
  if (!Number.isFinite(draft.amount)) return 'Enter a number.';
  if (purpose === 'thermal' && draft.thermal !== 'film') return null;
  if (purpose === 'thermal' && !Number.isFinite(draft.ambient)) return 'Enter the air temperature.';
  return draft.amount > 0 ? null : 'Enter an amount above 0.';
}
