/** Structural validation of a loaded building model (persistence boundary). */

import { isHexColor } from '@lib/isHexColor';
import { libraryAppearance } from '@core/model/appearanceLibrary';
import { isStringArray } from '@lib/isStringArray';
import { isFiniteNumber, isPositiveNumber } from '@lib/isFiniteNumber';
import { isVec3 } from '@lib/vec3';
import { isRecord } from '@lib/isRecord';
import { MEMBER_LAYER } from './evaluate/entities';
import { CARDINAL_MAX, CARDINAL_MIN, cardinalProblem, isCardinalPoint } from '../steel/cardinal';
import { findProfile } from '../steel/profiles';
import { slabCompositionErrors } from './slabValidate';
import { justificationError, placementFieldErrors } from './elements/wallPlacement';
import { FOOTING_COLUMNS_MAX } from '../industrial/foundations/footingGroup';
import { arcThrough } from './geometry/curvedWallGeometry';
import { parseWallLayers } from './elements/wallLayers';
import { isVec2 } from './model';
import { EQUIPMENT_SHAPES } from '../industrial/equipment/equipmentShape';
import { plantDataErrors } from '../plant/equipment/validatePlant';
import { accessElementErrors } from '../plant/structures/validateAccess';
import { appendAll } from '@lib/appendAll';

/** Problems with the optional landing fields of a stair (landingAt, landingLength, shape, turn, flightGap). */
function stairLandingErrors(key: string, stair: Record<string, unknown>): string[] {
  const errors: string[] = [];
  const { landingAt, landingLength, shape, turn, flightGap } = stair;
  const risers = typeof stair['riserCount'] === 'number' ? stair['riserCount'] : 0;
  if (
    landingAt !== undefined &&
    !(typeof landingAt === 'number' && Number.isInteger(landingAt) && landingAt >= 2 && landingAt <= risers - 2)
  ) {
    errors.push(`building element ${key}: landingAt must be an integer from 2 to riserCount - 2`);
  }
  if (landingLength !== undefined && !isPositiveNumber(landingLength))
    errors.push(`building element ${key}: landingLength must be a number > 0`);
  if (shape !== undefined && shape !== 'straight' && shape !== 'quarter_turn' && shape !== 'half_turn') {
    errors.push(`building element ${key}: shape must be straight, quarter_turn or half_turn`);
  }
  if (turn !== undefined && turn !== 'left' && turn !== 'right') errors.push(`building element ${key}: turn must be left or right`);
  if (flightGap !== undefined && !(isFiniteNumber(flightGap) && flightGap >= 0))
    errors.push(`building element ${key}: flightGap must be a number >= 0`);
  if (shape !== undefined && shape !== 'straight' && landingAt === undefined)
    errors.push(`building element ${key}: a ${String(shape)} stair needs landingAt`);
  return errors;
}

/** Numeric fields each category must carry (finite numbers). */
// prettier-ignore
const NUMBERS: Readonly<Record<string, ReadonlyArray<string>>> = {
  grid: [], wall: ['thickness', 'height', 'baseOffset'], door: ['offset', 'width', 'height', 'sillHeight'],
  window: ['offset', 'width', 'height', 'sillHeight'], slab: ['thickness', 'offset'], column: ['width', 'depth', 'height'],
  beam: ['width', 'depth', 'topOffset'], stair: ['angle', 'width', 'riserCount', 'riserHeight', 'treadDepth'], room: [], member: ['roll'],
  footing: ['width', 'length', 'thickness', 'topOffset'], panel: ['thickness'], equipment: ['angle', 'clearance', 'weight'],
  pipe: ['diameter'], tray: ['width', 'height'], plate: ['length', 'width', 'thickness', 'boltCount', 'boltDiameter'],
  curvedWall: ['thickness', 'height', 'baseOffset'], connection: ['plateThickness', 'boltRows', 'boltDiameter', 'haunchLength'],
  pipeSupport: ['rodLength', 'pedestalHeight'], grating: ['topOffset', 'bearingBarAngle'],
  railing: ['height', 'kneeRails', 'toePlate', 'postSpacingMax'],
  ladder: ['facing', 'climbHeight', 'clearWidth', 'rungPitch', 'rungCount', 'railExtension', 'backClearance'],
  steelStair: ['angle', 'rise', 'width', 'riserCount', 'riserHeight', 'going'], radialStair: ['angle', 'rise', 'width', 'riserCount', 'riserHeight'], assembly: ['generation'],
};

const CATEGORIES: ReadonlySet<string> = new Set(Object.keys(NUMBERS));

/** Numeric fields that may be zero or negative (every other numeric field must be > 0). */
// prettier-ignore
const SIGNED: Readonly<Record<string, ReadonlyArray<string>>> = {
  wall: ['baseOffset'], door: ['offset', 'sillHeight'], window: ['offset', 'sillHeight'], slab: ['offset'], beam: ['topOffset'],
  stair: ['angle', 'riserCount'], member: ['roll'], footing: ['topOffset'], equipment: ['angle', 'clearance', 'weight'],
  curvedWall: ['baseOffset'], connection: ['haunchLength'], pipeSupport: ['rodLength', 'pedestalHeight'], grating: ['topOffset', 'bearingBarAngle'],
  railing: ['kneeRails', 'toePlate'],
  ladder: ['facing', 'rungCount', 'railExtension', 'backClearance'],
  steelStair: ['angle'], radialStair: ['angle'],
};

/** Fields that must be strictly positive. */
const positiveFields = (category: string): string[] => (NUMBERS[category] ?? []).filter((field) => !SIGNED[category]?.includes(field));

/** Plan-point fields each category must carry (categories not listed carry none). */
// prettier-ignore
const POINTS: Readonly<Record<string, ReadonlyArray<string>>> = {
  grid: ['start', 'end'], wall: ['start', 'end'], column: ['location'], beam: ['start', 'end'], stair: ['start'], footing: ['location'],
  equipment: ['location'], curvedWall: ['start', 'through', 'end'],
};

const isPoint = (value: unknown): boolean => Array.isArray(value) && value.length >= 2 && value.every(isFiniteNumber);

const isPolygon = (value: unknown): boolean => Array.isArray(value) && value.length >= 3 && value.every(isPoint);

type Elements = Record<string, unknown>;

function wallLayerErrors(key: string, element: Elements): string[] {
  const raw = element['layers'];
  if (raw === undefined) return [];
  const layers = parseWallLayers(raw);
  const thickness = element['thickness'];
  if (typeof layers === 'string') return [`building element ${key}: ${layers}`];
  if (!(raw as unknown[]).every((layer) => isRecord(layer) && typeof layer['function'] === 'string')) {
    return [`building element ${key}: every stored layer needs a function`];
  }
  const total = layers.reduce((sum, layer) => sum + layer.thickness, 0);
  return typeof thickness === 'number' && Math.abs(total - thickness) > 1e-6 * Math.max(1, thickness)
    ? [`building element ${key}: layer thicknesses must add up to the wall thickness`]
    : [];
}

function connectionErrors(key: string, element: Elements, elements: Elements): string[] {
  const errors: string[] = [];
  for (const field of ['rafterId', 'otherId']) {
    const id = element[field];
    const member = typeof id === 'string' ? elements[id] : undefined;
    if (!isRecord(member) || member['category'] !== 'member') {
      errors.push(`building element ${key}: ${field} '${String(id)}' is not a steel member`);
    }
  }
  if (element['kind'] !== 'eaves' && element['kind'] !== 'apex') errors.push(`building element ${key}: kind must be eaves or apex`);
  if (element['end'] !== 'start' && element['end'] !== 'end') errors.push(`building element ${key}: end must be start or end`);
  return errors;
}

function plateErrors(key: string, element: Elements, elements: Elements): string[] {
  const errors: string[] = [];
  const memberId = element['memberId'];
  const host = typeof memberId === 'string' ? elements[memberId] : undefined;
  if (!isRecord(host) || host['category'] !== 'member' || host['role'] !== 'column') {
    errors.push(`building element ${key}: memberId '${String(memberId)}' is not a steel column`);
  }
  const bolts = element['boltCount'];
  if (!(typeof bolts === 'number' && Number.isInteger(bolts) && bolts % 2 === 0)) {
    errors.push(`building element ${key}: boltCount must be an even integer`);
  }
  const fixity = element['fixity'];
  if (fixity !== undefined && fixity !== 'pinned' && fixity !== 'fixed') {
    errors.push(`building element ${key}: fixity must be pinned or fixed`);
  }
  return errors;
}

function pipeSupportErrors(key: string, element: Elements, elements: Elements): string[] {
  const errors: string[] = [];
  const pipeId = element['pipeId'];
  const pipe = typeof pipeId === 'string' ? elements[pipeId] : undefined;
  // An id that is no building element may name a plant run (V1) or nothing (a deleted pipe or run: V1c, a file stays loadable; check_pipe_supports reports RTE_SUPPORT_ORPHAN).
  const names = typeof pipeId === 'string' && pipeId !== '';
  if (!names || (pipe !== undefined && (!isRecord(pipe) || pipe['category'] !== 'pipe')))
    errors.push(`building element ${key}: pipeId '${String(pipeId)}' is not a pipe`);
  if (!['shoe', 'hanger', 'guide', 'anchor'].includes(String(element['type']))) {
    errors.push(`building element ${key}: type must be shoe, hanger, guide or anchor`);
  }
  if (!isVec3(element['position'])) errors.push(`building element ${key}: position must be [x, y, z]`);
  const memberId = element['memberId'];
  if (memberId !== null && typeof memberId !== 'string') errors.push(`building element ${key}: memberId must be a steel member id or null`);
  for (const field of ['rodLength', 'pedestalHeight', 'standoff']) {
    const value = element[field];
    if (typeof value === 'number' && value < 0) errors.push(`building element ${key}: ${field} must be >= 0`);
  }
  const angle = element['standoffAngle'];
  if (angle !== undefined && !isFiniteNumber(angle)) errors.push(`building element ${key}: standoffAngle must be a finite number`);
  return errors;
}

function openingHostErrors(key: string, element: Elements, elements: Elements): string[] {
  const hostId = element['hostId'];
  if (typeof hostId !== 'string') return [`building element ${key}: hostId must be a string`];
  const host = elements[hostId];
  return isRecord(host) && (host['category'] === 'wall' || host['category'] === 'curvedWall')
    ? []
    : [`building element ${key}: hostId '${hostId}' is not a wall`];
}

/** A stored appearance is `{ libraryId: <known library id>, color?: "#rrggbb" }` and nothing else (no channels or texture references). */
function appearanceErrors(key: string, appearance: unknown): string[] {
  if (appearance === undefined) return [];
  const valid =
    isRecord(appearance) &&
    Object.keys(appearance).every((field) => field === 'libraryId' || field === 'color') &&
    typeof appearance['libraryId'] === 'string' &&
    libraryAppearance(appearance['libraryId']) !== undefined &&
    (appearance['color'] === undefined || (typeof appearance['color'] === 'string' && isHexColor(appearance['color'])));
  return valid ? [] : [`building element ${key}: appearance must be { libraryId: a library appearance id, color?: "#rrggbb" }`];
}

function baseFieldErrors(key: string, category: string, element: Elements): string[] {
  const errors: string[] = appearanceErrors(key, element['appearance']);
  if (element['id'] !== key) errors.push(`building element ${key}: id does not match its key`);
  if (typeof element['mark'] !== 'string') errors.push(`building element ${key}: mark must be a string`);
  if (!isStringArray(element['entityIds'])) errors.push(`building element ${key}: entityIds must be a string array`);
  for (const field of NUMBERS[category] ?? []) {
    const value = element[field];
    if (!isFiniteNumber(value)) errors.push(`building element ${key}: ${field} must be a finite number`);
  }
  for (const field of positiveFields(category)) {
    const value = element[field];
    if (typeof value === 'number' && !(value > 0)) errors.push(`building element ${key}: ${field} must be > 0`);
  }
  for (const field of ['sillHeight', 'clearance', 'weight']) {
    const value = element[field];
    if (typeof value === 'number' && value < 0) errors.push(`building element ${key}: ${field} must be >= 0`);
  }
  return errors;
}

function footingErrors(key: string, element: Elements): string[] {
  return [...footingMatErrors(key, element), ...footingGroupErrors(key, element)];
}

function footingGroupErrors(key: string, element: Elements): string[] {
  const errors: string[] = [];
  const top = element['topReinforcement'];
  if (
    top !== undefined &&
    !(
      isRecord(top) &&
      ['barDiameter', 'spacing', 'cover'].every((field) => isPositiveNumber(top[field])) &&
      (top['direction'] === 'x' || top['direction'] === 'y')
    )
  )
    errors.push(`building element ${key}: topReinforcement must have barDiameter, spacing, cover > 0 and direction x or y`);
  const { plinth, grout, combined } = element;
  if (
    plinth !== undefined &&
    !(
      isRecord(plinth) &&
      isPositiveNumber(plinth['width']) &&
      isPositiveNumber(plinth['length']) &&
      isFiniteNumber(plinth['height']) &&
      plinth['height'] >= 0
    )
  )
    errors.push(`building element ${key}: plinth must have width and length > 0 and height >= 0`);
  if (grout !== undefined && !(isFiniteNumber(grout) && grout > 0 && plinth !== undefined))
    errors.push(`building element ${key}: grout must be a number > 0 and needs a plinth`);
  if (combined !== undefined) {
    const ids = isRecord(combined) ? combined['columnIds'] : undefined;
    const feet = isRecord(combined) ? combined['feet'] : undefined;
    if (
      !(
        isRecord(combined) &&
        isStringArray(ids) &&
        ids.length >= 1 &&
        ids.length <= FOOTING_COLUMNS_MAX &&
        Array.isArray(feet) &&
        feet.length === ids.length &&
        feet.every(isPoint) &&
        isFiniteNumber(combined['edge']) &&
        combined['edge'] >= 0
      )
    )
      errors.push(
        `building element ${key}: combined must have columnIds (1-${FOOTING_COLUMNS_MAX}), one foot [x, y] per column and edge >= 0`,
      );
  }
  return errors;
}

function footingMatErrors(key: string, element: Elements): string[] {
  const reinforcement = element['reinforcement'];
  if (reinforcement === undefined) return [];
  const valid =
    isRecord(reinforcement) &&
    ['barDiameter', 'spacing', 'cover'].every((field) => {
      const value = reinforcement[field];
      return isPositiveNumber(value);
    });
  return valid ? [] : [`building element ${key}: reinforcement must have barDiameter, spacing and cover > 0`];
}

function stairErrors(key: string, element: Elements): string[] {
  const errors: string[] = [];
  const risers = element['riserCount'];
  if (!(typeof risers === 'number' && Number.isInteger(risers) && risers >= 1)) {
    errors.push(`building element ${key}: riserCount must be an integer >= 1`);
  }
  if (element['waistThickness'] !== undefined && !isPositiveNumber(element['waistThickness'])) {
    errors.push(`building element ${key}: waistThickness must be a number > 0`);
  }
  appendAll(errors, stairLandingErrors(key, element));
  return errors;
}

function planShapeErrors(key: string, category: string, element: Elements): string[] {
  const errors: string[] = [];
  for (const field of POINTS[category] ?? []) {
    if (!isPoint(element[field])) errors.push(`building element ${key}: ${field} must be [x, y]`);
  }
  if ((category === 'slab' || category === 'room') && !isPolygon(element['boundary'])) {
    errors.push(`building element ${key}: boundary must be a polygon of ≥ 3 [x, y] points`);
  }
  if (category === 'slab' && element['openings'] !== undefined) {
    const openings = element['openings'];
    if (!Array.isArray(openings) || !openings.every(isPolygon)) errors.push(`building element ${key}: openings must be polygons`);
  }
  return errors;
}

const MEMBER_ALLOWED: Readonly<Record<string, ReadonlyArray<string>>> = {
  startJoint: ['pinned', 'rigid'],
  endJoint: ['pinned', 'rigid'],
  baseFixity: ['pinned', 'fixed'],
};

function memberGeometryErrors(key: string, element: Elements): string[] {
  const errors: string[] = [];
  if (!isVec3(element['start']) || !isVec3(element['end'])) errors.push(`building element ${key}: start and end must be [x, y, z]`);
  if (typeof element['profile'] !== 'string') errors.push(`building element ${key}: profile must be a string`);
  const cardinalPoint = element['cardinalPoint'];
  if (cardinalPoint !== undefined && !isCardinalPoint(cardinalPoint))
    errors.push(`building element ${key}: cardinalPoint must be an integer ${CARDINAL_MIN} to ${CARDINAL_MAX}`);
  const section = findProfile(element['profile']);
  const problem = isCardinalPoint(cardinalPoint) && section !== undefined ? cardinalProblem(section, cardinalPoint) : null;
  if (problem !== null) errors.push(`building element ${key}: ${problem}`);
  if (element['mirror'] !== undefined && typeof element['mirror'] !== 'boolean')
    errors.push(`building element ${key}: mirror must be true or false`);
  for (const [field, values] of Object.entries(MEMBER_ALLOWED)) {
    const value = element[field];
    if (value !== undefined && !(typeof value === 'string' && values.includes(value))) {
      errors.push(`building element ${key}: ${field} must be ${values.join(' or ')}`);
    }
  }
  return errors;
}

function equipmentErrors(key: string, element: Elements): string[] {
  const errors: string[] = [];
  if (!(isVec3(element['size']) && element['size'].every((n) => n > 0))) {
    errors.push(`building element ${key}: size must be [length, width, height], all > 0`);
  }
  const shapeValue = element['shape'];
  if (shapeValue !== undefined && !(typeof shapeValue === 'string' && EQUIPMENT_SHAPES.includes(shapeValue))) {
    errors.push(`building element ${key}: shape must be one of ${EQUIPMENT_SHAPES.join(', ')}`);
  }
  appendAll(errors, plantDataErrors(key, element['plant']));
  return errors;
}

function roleErrors(key: string, category: string, element: Elements): string[] {
  const errors: string[] = [];
  const role = element['role'];
  if (category === 'member' && !(typeof role === 'string' && Object.keys(MEMBER_LAYER).includes(role))) {
    errors.push(`building element ${key}: role must be one of ${Object.keys(MEMBER_LAYER).join(', ')}`);
  }
  if (category === 'panel' && role !== 'roof' && role !== 'wall') errors.push(`building element ${key}: role must be roof or wall`);
  return errors;
}

const TEXT_FIELDS: Partial<Record<string, ReadonlyArray<string>>> = {
  wall: ['material'],
  door: ['material'],
  window: ['material'],
  slab: ['material'],
  column: ['material'],
  beam: ['material'],
  stair: ['material'],
  member: ['material'],
  footing: ['material'],
  panel: ['material'],
  equipment: ['name'],
  pipe: ['service', 'material'],
  tray: ['system'],
  plate: ['material'],
  curvedWall: ['material'],
  connection: ['material'],
};

function asBuiltErrors(key: string, element: Elements): string[] {
  const asBuilt = element['asBuilt'];
  return asBuilt !== undefined &&
    !(isRecord(asBuilt) && typeof asBuilt['extractionId'] === 'string' && typeof asBuilt['unverified'] === 'boolean')
    ? [`building element ${key}: asBuilt must be { extractionId, unverified }`]
    : [];
}

function pipeFieldErrors(key: string, element: Elements): string[] {
  const errors: string[] = [];
  for (const field of ['line', 'from', 'to']) {
    if (element[field] !== undefined && typeof element[field] !== 'string') {
      errors.push(`building element ${key}: ${field} must be a string`);
    }
  }
  const dn = element['dn'];
  if (dn !== undefined && !(typeof dn === 'number' && Number.isInteger(dn) && dn > 0)) {
    errors.push(`building element ${key}: dn must be a positive integer`);
  }
  return [...errors, ...asBuiltErrors(key, element)];
}

function pointListErrors(key: string, category: string, element: Elements): string[] {
  const errors: string[] = [];
  for (const [field, minimum] of [
    ['corners', 3],
    ['points', 2],
  ] as const) {
    const expected = (category === 'panel' && field === 'corners') || ((category === 'pipe' || category === 'tray') && field === 'points');
    const value = element[field];
    if (expected && !(Array.isArray(value) && value.length >= minimum && value.every(isVec3))) {
      errors.push(`building element ${key}: ${field} must be ≥ ${minimum} [x, y, z] points`);
    }
  }
  return errors;
}

function levelErrors(key: string, category: string, element: Elements, levels: Elements): string[] {
  if (category === 'grid' || category === 'door' || category === 'window') return [];
  const levelId = element['levelId'];
  return typeof levelId !== 'string' || !(levelId in levels)
    ? [`building element ${key}: levelId '${String(levelId)}' is not a known level`]
    : [];
}

function curvedWallErrors(key: string, element: Elements): string[] {
  return isVec2(element['start']) &&
    isVec2(element['through']) &&
    isVec2(element['end']) &&
    !arcThrough(element['start'], element['through'], element['end'])
    ? [`building element ${key}: start, through and end are collinear`]
    : [];
}

function categoryErrors(key: string, category: string, element: Elements, elements: Elements): string[] {
  switch (category) {
    case 'wall':
      return wallLayerErrors(key, element);
    case 'connection':
      return connectionErrors(key, element, elements);
    case 'plate':
      return plateErrors(key, element, elements);
    case 'pipeSupport':
      return pipeSupportErrors(key, element, elements);
    case 'door':
    case 'window':
      return openingHostErrors(key, element, elements);
    default:
      return [];
  }
}

function elementErrors(key: string, element: unknown, levels: Record<string, unknown>, elements: Record<string, unknown>): string[] {
  if (!isRecord(element)) return [`building element ${key} is not an object`];
  const category = element['category'];
  if (typeof category !== 'string' || !CATEGORIES.has(category)) return [`building element ${key}: unknown category '${String(category)}'`];
  return [
    ...baseFieldErrors(key, category, element),
    ...(category === 'footing' ? footingErrors(key, element) : []),
    ...(category === 'stair' ? stairErrors(key, element) : []),
    ...planShapeErrors(key, category, element),
    ...(category === 'member' ? [...memberGeometryErrors(key, element), ...asBuiltErrors(key, element)] : []),
    ...(category === 'equipment' ? equipmentErrors(key, element) : []),
    ...(category === 'slab' ? slabCompositionErrors(key, element) : []),
    ...(category === 'wall'
      ? [justificationError(key, element['justification']), ...placementFieldErrors(key, element, elements)].filter(
          (message) => message !== null,
        )
      : []),
    ...roleErrors(key, category, element),
    ...(TEXT_FIELDS[category] ?? []).flatMap((field) =>
      typeof element[field] !== 'string' ? [`building element ${key}: ${field} must be a string`] : [],
    ),
    ...(category === 'pipe' ? pipeFieldErrors(key, element) : []),
    ...pointListErrors(key, category, element),
    ...levelErrors(key, category, element, levels),
    ...(category === 'curvedWall' ? curvedWallErrors(key, element) : []),
    ...categoryErrors(key, category, element, elements),
    ...accessElementErrors(key, element, elements),
  ];
}

/** Errors describing why `raw` is not a usable BuildingModel (empty when valid). */
export function buildingErrors(raw: unknown): string[] {
  if (!isRecord(raw)) return ['building must be an object'];
  const errors: string[] = [];
  const levels = raw['levels'];
  const elements = raw['elements'];
  if (!isRecord(raw['project'])) errors.push('building.project must be an object');
  if (raw['uid'] !== undefined && typeof raw['uid'] !== 'string') errors.push('building.uid must be a string');
  const counters = raw['counters'];
  if (
    counters !== undefined &&
    !(isRecord(counters) && Object.values(counters).every((value) => typeof value === 'number' && Number.isInteger(value) && value >= 0))
  ) {
    errors.push('building.counters must map id prefixes to non-negative integers');
  }
  if (!isRecord(levels)) return [...errors, 'building.levels must be an object'];
  if (!isRecord(elements)) return [...errors, 'building.elements must be an object'];
  for (const [key, level] of Object.entries(levels)) {
    const valid =
      isRecord(level) &&
      level['id'] === key &&
      typeof level['name'] === 'string' &&
      isFiniteNumber(level['elevation']) &&
      typeof level['height'] === 'number' &&
      level['height'] > 0;
    if (!valid) errors.push(`building level ${key} is malformed (id, name, elevation, height > 0)`);
  }
  for (const [field, table] of [
    ['levelOrder', levels],
    ['elementOrder', elements],
  ] as const) {
    const order = raw[field];
    if (!isStringArray(order) || !(order as string[]).every((id) => id in table)) errors.push(`building.${field} must list known ids`);
  }
  for (const [key, element] of Object.entries(elements)) appendAll(errors, elementErrors(key, element, levels, elements));
  return errors;
}
