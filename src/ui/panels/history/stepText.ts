// What a history step did, in the words of the person reading it: "Force 200 N down on Arm", not add_fea_load. Pure.

import type { UnitSystem } from '@core/model/analysis';
import type { CadDocument, FeatureStep } from '@core/model/types';
import { isRecord } from '@lib/isRecord';
import { commandLabel, humanizeName } from '@ui/components/commandPalette/paramForm';
import { formatSignificant } from '@ui/panels/analysis/quantityFormat';
import { lengthUnitName, stressUnitName } from '@cae/index';

export interface StepText {
  readonly title: string;
  /** Second line; null when the title says it all. */
  readonly detail: string | null;
}

type Params = Readonly<Record<string, unknown>>;
/** What of the document a step's text names. */
export type StepTextDoc = Pick<CadDocument, 'entities' | 'units' | 'analysis'>;
type Doc = StepTextDoc;

/** A number, or the expression that drives it. */
function amount(value: unknown): string | null {
  if (typeof value === 'number') return Number.isFinite(value) ? formatSignificant(value) : null;
  return typeof value === 'string' && value.startsWith('=') ? value.slice(1) : null;
}

const dimensions = (value: unknown): string | null => {
  if (!Array.isArray(value) || value.length === 0) return null;
  const parts = value.map(amount);
  return parts.includes(null) ? null : parts.join(' × ');
};

const quantity = (value: unknown): string | null => {
  if (!isRecord(value) || typeof value['unit'] !== 'string') return null;
  const number = amount(value['value']);
  return number === null ? null : `${number} ${value['unit'].replace('degC', '°C').replace('degF', '°F')}`;
};

const text = (value: unknown): string | null => (typeof value === 'string' && value !== '' ? value : null);

const nameOf = (doc: Doc, id: unknown): string | null => {
  const entity = typeof id === 'string' ? doc.entities[id] : undefined;
  return entity === undefined ? null : (entity.name ?? humanizeName(entity.kind));
};

const on = (name: string | null): string => (name === null ? '' : ` on ${name}`);

const targetName = (doc: Doc, params: Params): string | null =>
  isRecord(params['target']) ? nameOf(doc, params['target']['entityId']) : null;

const systemOf = (doc: Doc, params: Params): UnitSystem =>
  (typeof params['analysisId'] === 'string' ? doc.analysis?.cases[params['analysisId']]?.unitSystem : undefined) ?? 'N-mm-t-s';

const WAYS = [
  ['along X', 'against X'],
  ['along Y', 'against Y'],
  ['up', 'down'],
] as const;

/** "down" for a vector along an axis; '' otherwise. */
function wayOf(vector: readonly number[]): string {
  const moving = vector.flatMap((value, axis) => (Math.abs(value) > 1e-9 * Math.hypot(...vector) ? [axis] : []));
  const [axis] = moving;
  const way = moving.length === 1 && axis !== undefined ? WAYS[axis] : undefined;
  return way === undefined || axis === undefined ? '' : ` ${(vector[axis] ?? 0) > 0 ? way[0] : way[1]}`;
}

function loadText(doc: Doc, params: Params): string | null {
  const kind = text(params['kind']);
  if (kind === null) return null;
  const system = systemOf(doc, params);
  const place = on(targetName(doc, params));
  if (kind === 'gravity') return 'Own weight';
  if (kind === 'pressure') {
    const value = amount(params['magnitude']);
    return value === null ? null : `Pressure ${value} ${stressUnitName(system)}${place}`;
  }
  const { vector } = params;
  if (!Array.isArray(vector) || !vector.every((value): value is number => typeof value === 'number')) return null;
  const force = system === 'lbf-in-slinch-s' ? 'lbf' : 'N';
  const unit = kind === 'moment' ? `${force}·${lengthUnitName(system)}` : force;
  return `${humanizeName(kind)} ${formatSignificant(Math.hypot(...vector))} ${unit}${kind === 'moment' ? '' : wayOf(vector)}${place}`;
}

function thermalText(doc: Doc, params: Params): string | null {
  const place = on(targetName(doc, params));
  switch (params['kind']) {
    case 'temperature':
      return `Kept at ${quantity(params['value']) ?? '?'}${place}`;
    case 'surface_flux':
      return `Heat input ${quantity(params['value']) ?? '?'}${place}`;
    case 'film':
      return `Air cooling at ${quantity(params['sinkTemperature']) ?? '?'}${place}`;
    default:
      return null;
  }
}

const SUPPORT: Readonly<Record<string, string>> = {
  fixed: 'Fixed',
  pinned: 'Pinned',
  symmetry: 'Symmetry',
  displacement: 'Imposed displacement',
};

const solid =
  (label: string) =>
  (doc: Doc, params: Params): string | null => {
    const size = dimensions(params['size']);
    if (size !== null) return `${label} ${size} ${doc.units}`;
    const radius = params['radius'];
    const diameter = typeof radius === 'number' ? `⌀${formatSignificant(radius * 2)}` : null;
    if (diameter === null) return null;
    const height = amount(params['height']);
    return `${label} ${diameter}${height === null ? '' : ` × ${height}`} ${doc.units}`;
  };

const TEXT: Readonly<Record<string, (doc: Doc, params: Params) => string | null>> = {
  add_box: solid('Box'),
  add_cylinder: solid('Cylinder'),
  add_sphere: solid('Sphere'),
  add_fea_load: loadText,
  add_fea_constraint: (doc, params) => {
    const kind = typeof params['kind'] === 'string' ? SUPPORT[params['kind']] : undefined;
    return kind === undefined ? null : `${kind}${on(targetName(doc, params))}`;
  },
  add_thermal_bc: thermalText,
  create_analysis: (_doc, params) => (text(params['name']) === null ? null : `New study: ${text(params['name'])}`),
  set_mesh_controls: (doc, params) => {
    const size = amount(params['globalSize']);
    return size === null ? null : `Mesh size ${size} ${doc.units}`;
  },
  set_safety_factors: (_doc, params) => {
    const { factors } = params;
    const value = amount(params['factor']) ?? (isRecord(factors) ? `${amount(factors['yield'])} / ${amount(factors['ultimate'])}` : null);
    return value === null ? null : `Required safety factor ${value}`;
  },
  set_material_property: (_doc, params) => {
    const property = text(params['property']);
    const value = amount(params['value']);
    if (property === null || value === null) return null;
    const unit = params['unit'] === '1' ? '' : ` ${text(params['unit']) ?? ''}`;
    return `${text(params['material']) ?? 'Material'}: ${property} ${value}${unit}`.trimEnd();
  },
  assign_material: (doc, params) => {
    const material = text(params['materialName']);
    const ids = Array.isArray(params['entityIds']) ? params['entityIds'] : [];
    const parts = ids.length === 1 ? nameOf(doc, ids[0]) : ids.length > 1 ? `${ids.length} parts` : null;
    return material === null ? null : `Material ${material}${on(parts)}`;
  },
  set_parameter: (_doc, params) => {
    const name = text(params['name']);
    const value = params['expression'] ?? params['value'];
    return name === null || (typeof value !== 'string' && typeof value !== 'number') ? null : `${name} = ${value}`;
  },
};

const MAX_VALUES = 3;

/** The first few plain values of any other command: "radius 5 · height 10". */
function valuesText(params: Params): string | null {
  const values = Object.entries(params).flatMap(([key, value]) => {
    const shown = amount(value) ?? dimensions(value) ?? quantity(value);
    return shown === null ? [] : [`${humanizeName(key).toLowerCase()} ${shown}`];
  });
  return values.length === 0 ? null : values.slice(0, MAX_VALUES).join(' · ');
}

export function stepText(doc: Doc, step: Pick<FeatureStep, 'name' | 'params' | 'label'>): StepText {
  const params: Params = isRecord(step.params) ? step.params : {};
  const own = step.label ?? text(params['name']);
  const said = TEXT[step.name]?.(doc, params) ?? null;
  if (said !== null) return { title: said, detail: own !== null && !said.includes(own) ? own : null };
  return { title: commandLabel(step.name), detail: own ?? valuesText(params) };
}
