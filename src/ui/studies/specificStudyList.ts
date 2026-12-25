// The studies beyond the four common ones, asked for in plain words: each names what it finds out and the few numbers it cannot start
// without, with their units. Pure: from those numbers to the commands that finish the case `partStudyActions` begins.

import { entityBoundsInDoc } from '@core/geometry/bounds';
import type { AnalysisType } from '@core/model/analysis';
import type { Material } from '@core/model/material';
import { evaluatePropertyModel, isRefused, resolvePropertyModel, type PropertyEvaluationOk } from '@core/model/propertyModelEval';
import { entityToTriangles } from '@core/geometry/entityTriangles';
import type { CadDocument, EntityId, Vec3 } from '@core/model/types';
import { MM_PER_UNIT } from '@core/model/units';
import { centroid3, cross3, len3, sub3 } from '@lib/vec3';
import { studySolids } from './partStudy';
import type { CommandAction } from './studyMaterials';

type SpecificStudyType = Exclude<AnalysisType, 'static' | 'modal' | 'buckling' | 'heat_steady'>;

interface StudyQuestion {
  readonly key: string;
  /** Label with its unit. */
  readonly label: string;
  /** What the field starts with; '' = the user has to say. */
  readonly start: string;
  /** A temperature may be negative, the rest may not. */
  readonly signed?: true;
}

type Answers = Readonly<Record<string, number>>;

export interface SpecificStudy {
  readonly type: SpecificStudyType;
  readonly question: string;
  readonly answer: string;
  readonly questions: readonly StudyQuestion[];
  /** Extra parameters of `create_analysis`. */
  readonly params?: (answers: Answers) => Record<string, unknown>;
  /** The commands after the parts are in the case (`$study`). */
  /** What the part lacks for this study, as an instruction; null = nothing. */
  readonly lacks?: (doc: CadDocument, partIds: readonly EntityId[]) => string | null;
  readonly setUp?: (answers: Answers, doc: CadDocument, partIds: readonly EntityId[]) => CommandAction[];
}

const ANALYSIS = { analysisId: '$study' } as const;
const degC = (value: number | undefined): { value: number | undefined; unit: 'degC' } => ({ value, unit: 'degC' });
const TYPED_IN = { citation: 'Typed in when the study was set up', grade: 'C' } as const;
const G = 9.80665;

const STRESS_FREE: StudyQuestion = { key: 'free', label: 'Temperature at which it is stress-free (°C)', start: '20', signed: true };
const HIGHEST: StudyQuestion = { key: 'highest', label: 'Highest frequency that matters (Hz)', start: '' };
const DAMPING: StudyQuestion = { key: 'damping', label: 'Damping (% of critical; 1 to 3 is common for metal)', start: '' };
/** The middle of the lowest flat face of the part, where it stands or is bolted down. */
function underside(doc: CadDocument, id: EntityId): Vec3 | null {
  const entity = doc.entities[id];
  if (entity === undefined) return null;
  const { min, max } = entityBoundsInDoc(doc, entity);
  const tolerance = 1e-3 * Math.max(max[0] - min[0], max[1] - min[1], max[2] - min[2]);
  const [first, ...rest] = entityToTriangles(entity, { components: {} })
    .filter((triangle) => triangle.every((corner) => corner[2] - min[2] < tolerance))
    .map((triangle) => ({ triangle, area: len3(cross3(sub3(triangle[1], triangle[0]), sub3(triangle[2], triangle[0]))) }))
    .filter(({ area }) => area > 0);
  return first === undefined ? null : centroid3(rest.reduce((best, item) => (item.area > best.area ? item : best), first).triangle);
}

/** Holds the parts that stand lowest by their underside. */
function heldBelow(doc: CadDocument, partIds: readonly EntityId[]): CommandAction[] {
  const bottoms = partIds.flatMap((entityId) => {
    const point = underside(doc, entityId);
    return point === null ? [] : [{ entityId, point }];
  });
  const lowest = Math.min(...bottoms.map(({ point }) => point[2]));
  return bottoms
    .filter(({ point }) => point[2] - lowest < 1e-6 * Math.max(1, Math.abs(lowest)))
    .map(({ entityId, point }, index) => ({
      command: 'add_fea_constraint',
      params: { ...ANALYSIS, name: `Underside ${index + 1}`, kind: 'fixed', target: { entityId, facesNear: [point] } },
    }));
}

const flatUnderside = (doc: CadDocument, partIds: readonly EntityId[]): string | null =>
  partIds.some((id) => underside(doc, id) !== null) ? null : 'The part needs a flat underside: that is where the base holds it.';

const materialOf = (doc: CadDocument, id: EntityId): Material | undefined => {
  const materialId = doc.entities[id]?.materialId;
  return materialId === undefined ? undefined : doc.materials[materialId];
};
const setWith = (material: Material | undefined, slot: 'plastic' | 'creep'): string | undefined =>
  material?.constitutiveSets?.find((set) => set[slot] !== undefined)?.id;

interface YieldLaw {
  readonly E: number;
  readonly nu: number;
  readonly Fty: number;
  readonly basis: string;
  readonly citation: string;
}

/** Stiffness and yield strength of the material as the document states them (room temperature), or why they cannot be used. */
function yieldLawOf(material: Material | undefined): YieldLaw | string {
  if (material === undefined) return 'has no material';
  const record = { name: material.name, propertyModels: material.propertyModels ?? [] };
  const read = (property: string, outputUnit: string): PropertyEvaluationOk | string => {
    const model = resolvePropertyModel(record, { property });
    if (isRefused(model)) return model.reason;
    const found = evaluatePropertyModel(record, model, { T: { value: 293.15, unit: 'K' } }, { outputUnit });
    return found.available ? found : found.reason;
  };
  const [E, nu, Fty] = [read('E', 'GPa'), read('nu', '1'), read('Fty', 'MPa')];
  if (typeof E === 'string') return E;
  if (typeof nu === 'string') return nu;
  if (typeof Fty === 'string') return Fty;
  const { sourceId, citation = sourceId } = Fty.provenance;
  return {
    E: E.value,
    nu: nu.value,
    Fty: Fty.value,
    basis: Fty.basis,
    citation: `E, nu and Fty of ${material.name}${citation === undefined ? '' : `: ${citation}`}`,
  };
}

function lacksMaterial(doc: CadDocument, partIds: readonly EntityId[], slot: 'plastic' | 'creep'): string | null {
  for (const id of partIds) {
    const material = materialOf(doc, id);
    if (setWith(material, slot) !== undefined) continue;
    const name = doc.entities[id]?.name ?? id;
    if (slot === 'creep') return `${name} needs a material with a creep law, from a creep test or the supplier (Materials panel).`;
    const law = yieldLawOf(material);
    if (typeof law === 'string')
      return `${name} needs a material with one stiffness and one yield strength (Materials panel): the yield point decides when it stays bent. ${law}.`;
  }
  return null;
}

const YIELDING = 'study_yielding';

/** A material yields at the strength the document gives it and hardens no further: the cautious reading of a single yield value. */
function yieldActions(doc: CadDocument, partIds: readonly EntityId[]): CommandAction[] {
  const materials = new Set(
    partIds.flatMap((id) => materialOf(doc, id) ?? []).filter((material) => setWith(material, 'plastic') === undefined),
  );
  return [
    ...[...materials].flatMap((own) => {
      const law = yieldLawOf(own);
      if (typeof law === 'string') return [];
      const material = own.name;
      const record = { basis: law.basis, source: { citation: law.citation } };
      return [
        {
          command: 'add_material_model',
          params: {
            material,
            id: 'study_elastic',
            model: { kind: 'elastic_isotropic', E: { value: law.E, unit: 'GPa' }, nu: { value: law.nu, unit: '1' } },
            ...record,
          },
        },
        {
          command: 'add_material_model',
          params: {
            material,
            id: 'study_yield',
            model: {
              kind: 'j2_plasticity',
              isotropic: { kind: 'perfect', yieldStress: { value: law.Fty, unit: 'MPa' } },
              kinematic: { kind: 'none' },
            },
            validity: [{ variable: 'equivalentPlasticStrain', unit: '1', data: [0, 0.05] }],
            ...record,
          },
        },
        {
          command: 'define_constitutive_set',
          params: { material, set: { id: YIELDING, elastic: 'study_elastic', plastic: 'study_yield' } },
        },
      ];
    }),
    ...partIds.map((entityId) => ({
      command: 'set_part_constitutive_set',
      params: { ...ANALYSIS, entityId, constitutiveSetId: setWith(materialOf(doc, entityId), 'plastic') ?? YIELDING },
    })),
  ];
}

/** The solid right under the part, to print on. */
function plateUnder(doc: CadDocument, partIds: readonly EntityId[]): EntityId | null {
  const boxes = studySolids(doc).flatMap((id) => {
    const entity = doc.entities[id];
    return entity === undefined ? [] : [{ id, ...entityBoundsInDoc(doc, entity) }];
  });
  const bottom = Math.min(...boxes.filter(({ id }) => partIds.includes(id)).map(({ min }) => min[2]));
  const under = boxes.find(({ id, min, max }) => !partIds.includes(id) && Math.abs(max[2] - bottom) < 1e-3 * (max[2] - min[2]));
  return under?.id ?? null;
}

/** Modes the damping is given for: every mode a case may hold. */
const EVERY_MODE = { fromMode: 1, toMode: 100 } as const;

const shaken = (
  doc: CadDocument,
  partIds: readonly EntityId[],
  { damping = 0 }: Answers,
  base: Record<string, unknown>,
): CommandAction[] => [
  ...heldBelow(doc, partIds),
  {
    command: 'set_dynamic_damping',
    params: { ...ANALYSIS, model: 'modal', ratios: [{ ...EVERY_MODE, zeta: damping / 100 }], source: TYPED_IN },
  },
  { command: 'set_base_excitation', params: { ...ANALYSIS, direction: 'z', ...base } },
];

/** Falls on a hard floor just under it, already at the speed it reaches there. */
function drop({ height = 0 }: Answers, doc: CadDocument, partIds: readonly EntityId[]): CommandAction[] {
  const boxes = partIds.flatMap((id) => {
    const entity = doc.entities[id];
    return entity === undefined ? [] : [entityBoundsInDoc(doc, entity)];
  });
  const floor = Math.min(...boxes.map(({ min }) => min[2]));
  return [
    {
      command: 'set_explicit_controls',
      params: { ...ANALYSIS, endTime: { value: 2, unit: 'ms' }, historyInterval: { value: 0.01, unit: 'ms' } },
    },
    { command: 'add_rigid_wall', params: { ...ANALYSIS, name: 'floor', point: [0, 0, floor], normal: [0, 0, 1] } },
    ...partIds.map((entityId) => ({
      command: 'set_initial_velocity',
      params: { ...ANALYSIS, entityId, velocity: { vector: [0, 0, -Math.sqrt(2 * G * height)], unit: 'm/s' } },
    })),
  ];
}

export const SPECIFIC_STUDIES: readonly SpecificStudy[] = [
  {
    type: 'nonlinear_static',
    question: 'Does it stay bent?',
    answer: 'Large bending and permanent deformation past the yield point',
    questions: [],
    lacks: (doc, partIds) => lacksMaterial(doc, partIds, 'plastic'),
    setUp: (_, doc, partIds) => [
      { command: 'set_nonlinear_controls', params: { ...ANALYSIS, nlgeom: true } },
      ...yieldActions(doc, partIds),
    ],
  },
  {
    type: 'explicit_dynamics',
    question: 'Does it survive a drop?',
    answer: 'A fall flat onto a hard floor, and the shock through the part',
    questions: [{ key: 'height', label: 'It falls from (m)', start: '' }],
    setUp: drop,
  },
  {
    type: 'coupled_temperature_displacement',
    question: 'Does heat make it crack or warp?',
    answer: 'Temperature through the part and the stress it causes, together',
    questions: [STRESS_FREE],
    params: ({ free }) => ({ referenceTemperature: degC(free) }),
  },
  {
    type: 'thermo_static',
    question: 'What if the whole part is hot or cold?',
    answer: 'Stress when it is held and cannot grow or shrink freely',
    questions: [STRESS_FREE, { key: 'temperature', label: 'Temperature it gets to (°C)', start: '', signed: true }],
    params: ({ free }) => ({ referenceTemperature: degC(free) }),
    setUp: ({ temperature }) => [
      { command: 'set_temperature_field', params: { ...ANALYSIS, source: { kind: 'uniform', value: degC(temperature) } } },
    ],
  },
  {
    type: 'heat_transient',
    question: 'How fast does it heat up?',
    answer: 'Temperature over time, from a start temperature',
    questions: [
      { key: 'start', label: 'It starts at (°C)', start: '20', signed: true },
      { key: 'seconds', label: 'Follow it for (seconds)', start: '' },
    ],
    setUp: ({ start, seconds }) => [
      { command: 'set_initial_temperature', params: { ...ANALYSIS, value: start, unit: 'degC' } },
      { command: 'set_thermal_step', params: { ...ANALYSIS, endTimeS: seconds } },
    ],
  },
  {
    type: 'frequency_response',
    question: 'What does a shaking base do to it?',
    answer: 'Held at its underside and shaken up and down: how much it amplifies each frequency',
    questions: [HIGHEST, { key: 'amplitude', label: 'Shaking of the base (g)', start: '1' }, DAMPING],
    params: ({ highest }) => ({ fMaxHz: highest }),
    lacks: flatUnderside,
    setUp: (answers, doc, partIds) => shaken(doc, partIds, answers, { amplitudeG: answers['amplitude'] }),
  },
  {
    type: 'random_response',
    question: 'Does it survive transport or launch?',
    answer: 'Held at its underside, random vibration up and down at one level',
    questions: [HIGHEST, { key: 'level', label: 'Vibration level (g²/Hz)', start: '' }, DAMPING],
    params: ({ highest }) => ({ fMaxHz: highest }),
    lacks: flatUnderside,
    setUp: (answers, doc, partIds) => {
      const { highest = 0, level = 0 } = answers;
      const spectrum = `flat_${level}_to_${highest}_hz`.replace(/\W/g, '_');
      return [
        {
          command: 'define_vibration_spectrum',
          params: {
            name: spectrum,
            points: [
              [Math.min(20, highest / 10), level],
              [highest, level],
            ],
            source: TYPED_IN,
          },
        },
        ...shaken(doc, partIds, answers, { spectrum }),
      ];
    },
  },
  {
    type: 'creep',
    question: 'Does it sag over the years?',
    answer: 'Slow stretching under a steady load; the material needs creep data',
    questions: [
      { key: 'hours', label: 'The load stays for (hours)', start: '' },
      { key: 'temperature', label: 'At (°C)', start: '20', signed: true },
    ],
    lacks: (doc, partIds) => lacksMaterial(doc, partIds, 'creep'),
    setUp: ({ hours = 0, temperature }) => [
      {
        command: 'set_creep_step',
        params: { ...ANALYSIS, duration: { value: hours * 3600, unit: 's' }, temperature: degC(temperature), cetol: 1e-4 },
      },
    ],
  },
  {
    type: 'am_build_distortion',
    question: 'Does it warp while it is 3D-printed?',
    answer: 'Metal printing on a base plate, layer by layer. Model the plate as a solid right under the part.',
    questions: [
      { key: 'layer', label: 'Layer thickness to compute with (mm; 5 to 20 real layers)', start: '' },
      { key: 'shrinkage', label: 'Shrinkage of a layer as it cools (%, from a test print)', start: '' },
    ],
    lacks: (doc, partIds) => (plateUnder(doc, partIds) === null ? 'Add the base plate: a solid the part stands on.' : null),
    setUp: ({ layer = 0, shrinkage = 0 }, doc, partIds) => {
      const plateEntityId = plateUnder(doc, partIds) ?? '';
      const inPlane = -shrinkage / 100;
      return [
        { command: 'set_part_idealization', params: { ...ANALYSIS, entityId: plateEntityId } },
        ...heldBelow(doc, [plateEntityId]),
        {
          command: 'am_build_setup',
          params: { ...ANALYSIS, buildDirection: [0, 0, 1], plateEntityId, layerHeight: layer / MM_PER_UNIT[doc.units] },
        },
        {
          command: 'set_inherent_strain',
          params: { ...ANALYSIS, exx: inPlane, eyy: inPlane, ezz: 0, source: TYPED_IN.citation, calibrated: false },
        },
      ];
    },
  },
];

/** The typed answers as numbers; a string says which one is missing or impossible. */
export function readAnswers(study: SpecificStudy, typed: Readonly<Record<string, number | undefined>>): Answers | string {
  for (const { key, label, signed } of study.questions) {
    const value = typed[key];
    if (value === undefined || (signed === undefined && value <= 0)) return `Fill in: ${label}.`;
  }
  const temperatures = study.questions.filter(({ signed }) => signed === true);
  if (temperatures.some(({ key }) => (typed[key] ?? 0) < -273.15)) return 'Nothing is colder than -273.15 °C.';
  return Object.fromEntries(study.questions.map(({ key }) => [key, typed[key] ?? 0]));
}
