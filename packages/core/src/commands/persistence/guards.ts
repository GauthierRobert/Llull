import { dimensionRefProblem } from './dimensionRefValidation';
import { appearanceShapeProblem, meshAttributeProblem } from './appearanceValidation';
import { storedMaterialModelsProblem } from '../document/materialModelStored';
import { getMeshAssetPort } from '../../geometry/mesh/assets';
import type { MeshAssetRef } from '../../model/meshProvenance';
import { storedModelsProblem } from '../document/propertyModelSchema';
import { formHash } from '../document/propertyModels';
import { recordProblem } from './materialRecordValidation';
import { type Layer, type CameraState, type EntityKind, type Vec3, SHAPE2D_KINDS, SOLID_KINDS, FINISH_PATTERNS } from '../../model/types';
import { decalWrapFieldsProblem } from './decalGuard';
import { helixProblem, sweepDesignProblem } from './sweepGuard';
import { exactSectionsProblem, nurbsCurveProblem, nurbsSurfaceProblem, surfaceTrimsProblem } from './nurbsGuard';
import type { NurbsCurveData } from '../../lib/nurbs/types';
import { CURVE_KINDS, SHEET_KINDS } from '../../model/curveKinds';
import { isRecord } from '../../lib/isRecord';
import { isFiniteNumber, isPositiveNumber } from '../../lib/isFiniteNumber';
import { isVec3 } from '../../lib/vec3';
import { isHexColor } from '../../lib/isHexColor';
import { MAX_ARC_ANGLE } from '../../lib/angle';
import { FACE_COLORED_KINDS } from '../../geometry/faceColors';
import { validateShapeRecipe } from '../../geometry/shapeRecipe';
import { chainIssue } from '../../geometry/curveSegments';
import { curvesProblem, isCurveSegment } from './curvesGuard';
import { regionProblem } from './regionGuard';
import { MAX_SUBDIVISION_LEVELS, type Cage, cageProblem } from '../../geometry/subdivision';
import { settleBudgetProblem } from '../../geometry/subd/settle';
import { subdivisionFieldsProblem } from '../../geometry/subd/validate';
import type { CurveSegment } from '../../model/curve';
import { isVec2 } from '../../lib/vec2';
import {
  MAX_DISPLAY_PRECISION,
  MAX_IMAGE_DATA_URL_LENGTH,
  MAX_IMPORT_TRIANGLES,
  MAX_STORED_PROFILE_POINTS,
  MAX_REVOLVE_SEGMENTS,
  MAX_SPLINE_CONTROL_POINTS,
} from '../limits';
import { POSITIVE_FIELDS } from '../../model/positiveFields';
import { hypotOf } from '../../lib/hypotOf';
import { SCENE_KINDS } from '../../model/sceneKinds';
import { cameraFieldsProblem, lightFieldsProblem } from '../scene/validate';

/** First problem of a saved image underlay's raster fields, or null (the payload is not decoded). */
function imageProblem(v: Record<string, unknown>): string | null {
  const dataUrl = v['dataUrl'];
  if (typeof dataUrl !== 'string' || !/^data:image\/(png|jpeg|jpg);base64,/.test(dataUrl))
    return 'dataUrl must be a base64 data:image/png or data:image/jpeg URL';
  if (dataUrl.length > MAX_IMAGE_DATA_URL_LENGTH) return `dataUrl exceeds ${MAX_IMAGE_DATA_URL_LENGTH} characters`;
  const opacity = v['opacity'];
  if (!isFiniteNumber(opacity) || opacity < 0 || opacity > 1) return `opacity must be in [0, 1], got ${String(opacity)}`;
  if (typeof v['locked'] !== 'boolean') return 'locked must be a boolean';
  return null;
}

/** First structural problem of a saved sweep (path chain + section + SWG fields), or null. */
function sweepProblem(v: Record<string, unknown>): string | null {
  if (v['faceLayout'] !== undefined && v['faceLayout'] !== 'joined')
    return `faceLayout must be 'joined' or absent, got ${JSON.stringify(v['faceLayout'])}`;
  return sweepGeometryProblem(v) ?? (Array.isArray(v['path']) ? sweepDesignProblem(v, v['path'] as CurveSegment<Vec3>[]) : null);
}

function sweepGeometryProblem(v: Record<string, unknown>): string | null {
  const path = v['path'];
  if (!Array.isArray(path) || path.length === 0 || !path.every((s) => isCurveSegment(s, 3)))
    return 'path must be a non-empty array of line/arc/bezier/ellipse segments with [x, y, z] points';
  // sweep_profile accepts closed loops (no end caps) unless the section varies along the path
  const chain = path as CurveSegment<Vec3>[];
  const closed = chainIssue(chain, true) === null;
  if (closed && v['stations'] !== undefined) return 'path invalid — stations need an open path';
  const pathIssue = chainIssue(chain, closed);
  if (pathIssue !== null) return `path invalid — ${pathIssue}`;
  const stations = stationsProblem(v['stations']);
  if (stations !== null) return stations;
  const section = v['section'];
  if (!isRecord(section)) return 'section must be an object';
  if (section['shape'] === 'circle') {
    if (!isPositiveNumber(section['radius'])) return 'section radius must be finite and > 0';
    const bore = section['innerRadius'];
    if (bore !== undefined && !(isPositiveNumber(bore) && bore < (section['radius'] as number)))
      return 'section innerRadius must be > 0 and < radius';
    return null;
  }
  const profile = section['profile'];
  if (section['shape'] !== 'profile' || !Array.isArray(profile) || profile.length < 3 || !profile.every(isVec2))
    return "section must be { shape: 'circle', radius } or { shape: 'profile', profile (>= 3 points) }";
  return curvesProblem(section['curves']);
}

/** Optional text decals of an entity, or null when absent / valid. */
function decalsProblem(decals: unknown): string | null {
  if (decals === undefined) return null;
  if (!Array.isArray(decals)) return 'decals must be an array';
  for (const decal of decals) {
    if (!isRecord(decal) || typeof decal['id'] !== 'string' || typeof decal['text'] !== 'string')
      return 'each decal needs an id and a text';
    if (decal['text'].trim() === '') return `decal ${decal['id']}: text must not be empty`;
    if (!isVec3(decal['center']) || !isVec3(decal['normal'])) return `decal ${String(decal['id'])}: center and normal must be finite Vec3`;
    if (hypotOf(decal['normal'] as readonly number[]) < 1e-12) return `decal ${String(decal['id'])}: normal must be non-zero`;
    if (!isFiniteNumber(decal['angle']) || !['width', 'height', 'depth'].every((k) => isPositiveNumber(decal[k])))
      return `decal ${String(decal['id'])}: angle must be finite and width / height / depth > 0`;
    if (!isHexColor(decal['color']) || (decal['background'] !== undefined && !isHexColor(decal['background'])))
      return `decal ${String(decal['id'])}: color / background must be #rrggbb`;
    const wrapIssue = decalWrapFieldsProblem(decal);
    if (wrapIssue !== null) return `decal ${String(decal['id'])}: ${wrapIssue}`;
  }
  return null;
}

/** Rings: >= `minRings` arrays of equal length >= 3 holding finite points of `dims` numbers. */
function ringsProblem(rings: unknown, dims: number, minRings: number): string | null {
  const isPoint = (p: unknown): boolean => Array.isArray(p) && p.length === dims && p.every(isFiniteNumber);
  if (!Array.isArray(rings) || rings.length < minRings) return `needs >= ${minRings} rings`;
  const size = Array.isArray(rings[0]) ? rings[0].length : 0;
  const ok = rings.every((ring) => Array.isArray(ring) && ring.length === size && size >= 3 && ring.every(isPoint));
  return ok ? null : `rings must share one length >= 3 and hold finite ${dims}D points`;
}

/** A subdivision entity's cage + levels, or null when valid. */
function subdivisionProblem(v: Record<string, unknown>): string | null {
  const { vertices, faces, creases, levels } = v;
  const isIndexList = (list: unknown): boolean => Array.isArray(list) && list.every((n) => Number.isInteger(n));
  if (!Array.isArray(vertices) || !vertices.every(isVec3)) return 'vertices must be finite [x, y, z] points';
  if (!Array.isArray(faces) || !faces.every(isIndexList)) return 'faces must be arrays of vertex indices';
  if (!Array.isArray(creases) || !creases.every((c) => isIndexList(c) && c.length === 2))
    return 'creases must be [a, b] vertex index pairs';
  if (!Number.isInteger(levels) || (levels as number) < 0 || (levels as number) > MAX_SUBDIVISION_LEVELS)
    return `levels must be an integer 0..${MAX_SUBDIVISION_LEVELS}`;
  const cage = {
    vertices,
    faces,
    creases,
    edgeSharpness: v['edgeSharpness'],
    vertexSharpness: v['vertexSharpness'],
    boundary: v['boundary'],
  } as Cage;
  const structural = subdivisionFieldsProblem(v) ?? cageProblem(cage);
  return structural ?? (settleBudgetProblem(cage) === null ? null : `DIR_SHARPNESS_BUDGET: ${settleBudgetProblem(cage)}`);
}

/** Optional variable-section stations of a sweep, or null when absent / valid. */
function stationsProblem(stations: unknown): string | null {
  if (stations === undefined) return null;
  if (!Array.isArray(stations) || !stations.every((s) => isRecord(s) && isFiniteNumber(s['at'])))
    return 'stations must be { at, ring } entries';
  const ats = stations.map((s) => (s as Record<string, unknown>)['at'] as number);
  if (ats[0] !== 0 || ats[ats.length - 1] !== 1 || ats.some((at, i) => i > 0 && !(at > (ats[i - 1] as number))))
    return 'station at values must rise strictly from 0 to 1';
  const problem = ringsProblem(
    stations.map((s) => (s as Record<string, unknown>)['ring']),
    2,
    2,
  );
  return problem === null ? null : `stations ${problem}`;
}

const VALID_ENTITY_KINDS: ReadonlySet<string> = new Set([
  ...SOLID_KINDS,
  ...SHAPE2D_KINDS,
  ...CURVE_KINDS,
  ...SHEET_KINDS,
  ...SCENE_KINDS,
  'instance',
]);

export function validateCamera(v: unknown): v is CameraState {
  if (!isRecord(v)) return false;
  return isVec3(v['target']) && isFiniteNumber(v['azimuth']) && isFiniteNumber(v['polar']) && isFiniteNumber(v['distance']);
}

export function validateLayer(v: unknown): v is Layer {
  if (!isRecord(v)) return false;
  return (
    typeof v['id'] === 'string' && typeof v['name'] === 'string' && typeof v['visible'] === 'boolean' && typeof v['locked'] === 'boolean'
  );
}

const MAX_FACE_COLORS = 4096;

/** A face signature: a normal of length at most 1, a centre inside the body box (fractions 0..1) and an outward sign of 1 or -1. */
function validSignature(sig: unknown): boolean {
  if (!isRecord(sig) || !isVec3(sig['normal']) || !isVec3(sig['centre']) || !isVec3(sig['span'])) return false;
  const [nx, ny, nz] = sig['normal'];
  return (
    Math.hypot(nx, ny, nz) <= 1.0001 &&
    sig['centre'].every((c) => c >= -0.001 && c <= 1.001) &&
    sig['span'].every((c) => c >= -0.001 && c <= 1.001) &&
    (sig['outward'] === 1 || sig['outward'] === -1)
  );
}

function faceColorsProblem(kind: string, faceColors: unknown): string | null {
  if (faceColors === undefined) return null;
  if (!FACE_COLORED_KINDS.has(kind)) return `faceColors apply to mesh solids and parametric solids, not a ${kind}`;
  const valid = (f: unknown): boolean =>
    isRecord(f) && isVec3(f['near']) && isHexColor(f['color']) && (f['sig'] === undefined || (kind !== 'mesh' && validSignature(f['sig'])));
  const ok = Array.isArray(faceColors) && faceColors.length <= MAX_FACE_COLORS && faceColors.every(valid);
  return ok
    ? null
    : `faceColors must be an array of at most ${MAX_FACE_COLORS} { near: [x, y, z], color: "#rrggbb", sig?: { normal, centre and span (0..1 of the body box), outward: 1 | -1 } (parametric solids only) }`;
}

/** First problem of an entity's base fields, then its kind-specific fields, or null. */
export function validateEntityValue(v: unknown): string | null {
  if (!isRecord(v)) return 'entity is not an object';
  const { id, kind, position, rotation, layerId, color } = v;
  if (typeof id !== 'string') return 'entity.id is not a string';
  if (typeof kind !== 'string') return `entity ${id}: kind is not a string`;
  if (!VALID_ENTITY_KINDS.has(kind)) return `entity ${id}: unknown kind '${kind}'`;
  if (!isVec3(position)) return `entity ${id}: position must be a Vec3 of finite numbers`;
  if (!isVec3(rotation)) return `entity ${id}: rotation must be a Vec3 of finite numbers`;
  if (typeof layerId !== 'string') return `entity ${id}: layerId is not a string`;
  if (!isHexColor(color)) return `entity ${id}: color '${String(color)}' is not a valid hex color (#rrggbb)`;
  const decals = decalsProblem(v['decals']);
  if (decals !== null) return `entity ${id}: ${decals}`;
  const faceColors = faceColorsProblem(kind, v['faceColors']);
  if (faceColors !== null) return `entity ${id} (${kind}): ${faceColors}`;
  for (const field of POSITIVE_FIELDS[kind] ?? []) {
    const value = v[field];
    if (!isPositiveNumber(value)) return `entity ${id} (${kind}): ${field} must be finite and > 0, got ${String(value)}`;
  }
  const optional = baseOptionalProblem(v);
  if (optional !== null) return `entity ${id} (${kind}): ${optional}`;
  const problem = KIND_PROBLEMS[kind as EntityKind](v);
  return problem === null ? null : `entity ${id} (${kind}): ${problem}`;
}

/** First problem of `v[key]` as a `length`-component array whose items pass `ok`, or null. */
function tupleProblem(v: Record<string, unknown>, key: string, ok: (c: unknown) => boolean, what: string): string | null {
  const value = v[key];
  if (!Array.isArray(value) || value.length !== 3) return `${key} must be a 3-element array`;
  const bad = value.findIndex((c: unknown) => !ok(c));
  return bad < 0 ? null : `${key}[${bad}] must be ${what}, got ${String(value[bad])}`;
}

const sizeProblem = (v: Record<string, unknown>): string | null => tupleProblem(v, 'size', isPositiveNumber, 'finite and > 0');

const noProblem = (): null => null;

function loftProblem(v: Record<string, unknown>): string | null {
  const base = ringsProblem(v['rings'], 3, 2) ?? (typeof v['ruled'] === 'boolean' ? null : 'ruled must be a boolean');
  const faces = v['faces'];
  if (v['closed'] !== undefined && typeof v['closed'] !== 'boolean') return 'closed must be a boolean';
  if (v['polygon'] !== undefined && v['polygon'] !== true) return 'polygon must be true when present';
  if (v['polygon'] === true) {
    if (v['ruled'] !== true) return 'polygon: true needs ruled: true';
    if (v['faces'] !== undefined || v['sections'] !== undefined) return 'polygon: true excludes faces and sections';
    if (v['closed'] === true) return 'polygon: true excludes closed: true';
  }
  if (v['caps'] !== undefined && v['caps'] !== 0 && v['caps'] !== 1 && v['caps'] !== 2) return 'caps must be 0, 1 or 2';
  if (base === null && faces !== undefined) {
    if (!Array.isArray(faces) || faces.length < 1 || faces.length > 64) return 'faces must list 1..64 NURBS surfaces';
    for (let i = 0; i < faces.length; i++) {
      const problem = nurbsSurfaceProblem(faces[i], `faces.${i}`);
      if (problem !== null) return problem;
    }
  }
  const sections = v['sections'];
  if (base !== null || sections === undefined) return base;
  if (!Array.isArray(sections) || sections.length !== (v['rings'] as unknown[]).length) return 'sections must list one curve per ring';
  for (let i = 0; i < sections.length; i++) {
    const problem = nurbsCurveProblem(sections[i], `sections.${i}`);
    if (problem !== null) return problem;
  }
  return exactSectionsProblem(sections as NurbsCurveData[]);
}

/** Optional BaseEntity fields (`name`, `tags`, `materialId`, `patternSourceId`, `fastener`) must have their declared types, or null. */
function baseOptionalProblem(v: Record<string, unknown>): string | null {
  if (v['name'] !== undefined && typeof v['name'] !== 'string') return 'name must be a string';
  if (v['materialId'] !== undefined && typeof v['materialId'] !== 'string') return 'materialId must be a string';
  if (v['patternSourceId'] !== undefined && typeof v['patternSourceId'] !== 'string') return 'patternSourceId must be a string';
  if (v['appearance'] !== undefined) {
    const problem = appearanceShapeProblem('appearance', v['appearance']);
    if (problem !== null) return problem;
  }
  if (v['fastener'] !== undefined && v['fastener'] !== true) return 'fastener must be true when present';
  if (v['fastener'] === true && v['kind'] !== 'instance' && !(SOLID_KINDS as readonly string[]).includes(String(v['kind'])))
    return 'fastener applies to 3D solids and instances only';
  const tags = v['tags'];
  if (tags !== undefined && !(Array.isArray(tags) && tags.every((t) => typeof t === 'string'))) return 'tags must be an array of strings';
  return null;
}

/** `v[key]` must be a Vec2 of finite numbers, or null. */
function vec2Problem(v: Record<string, unknown>, key: string): string | null {
  return isVec2(v[key]) ? null : `${key} must be [x, y] of finite numbers`;
}

/** `v[key]` must be a list of `min..max` finite Vec2, or null. */
function pointListProblem(v: Record<string, unknown>, key: string, min: number, max: number): string | null {
  const list = v[key];
  if (!Array.isArray(list) || list.length < min || list.length > max || !list.every(isVec2))
    return `${key} must be ${min}..${max} [x, y] points of finite numbers`;
  return null;
}

/** First problem among the checks (stops at the first non-null). */
function firstProblem(...checks: ReadonlyArray<string | null>): string | null {
  return checks.find((problem) => problem !== null) ?? null;
}

const finiteField =
  (key: string) =>
  (v: Record<string, unknown>): string | null =>
    isFiniteNumber(v[key]) ? null : `${key} must be a finite number, got ${String(v[key])}`;

const arcAngleField =
  (key: string) =>
  (v: Record<string, unknown>): string | null =>
    finiteField(key)(v) ??
    (Math.abs(v[key] as number) <= MAX_ARC_ANGLE ? null : `${key} must be within ±${MAX_ARC_ANGLE} rad, got ${String(v[key])}`);

const closedFlagProblem = (v: Record<string, unknown>): string | null =>
  v['closed'] === undefined || typeof v['closed'] === 'boolean' ? null : 'closed must be a boolean';

function revolutionProblem(v: Record<string, unknown>): string | null {
  const { segments, axis, angle } = v;
  if (!Number.isInteger(segments) || (segments as number) < 3 || (segments as number) > MAX_REVOLVE_SEGMENTS)
    return `segments must be an integer 3..${MAX_REVOLVE_SEGMENTS}, got ${String(segments)}`;
  if (!isVec3(axis) || Math.hypot(axis[0], axis[1], axis[2]) < 1e-12) return 'axis must be a non-zero [x, y, z] of finite numbers';
  if (!isFiniteNumber(angle) || angle <= 0 || angle > 2 * Math.PI + 1e-9) return `angle must be in (0, 2π], got ${String(angle)}`;
  return firstProblem(pointListProblem(v, 'profile', 3, MAX_STORED_PROFILE_POINTS), curvesProblem(v['curves']));
}

const PRIMITIVE_TYPES: ReadonlySet<unknown> = new Set(['plane', 'cylinder', 'cone', 'sphere', 'freeform']);
const MESH_SOURCE_FORMATS: ReadonlySet<unknown> = new Set(['stl-ascii', 'stl-binary', 'obj', 'ply', '3mf', 'generated']);

const sameVec3 = (a: unknown, b: ReadonlyArray<number>): boolean =>
  Array.isArray(a) && a.length === 3 && a.every((value, index) => value === b[index]);

/** True when the validated asset reference `ref` states what `stored` (the store's manifest) states. */
function sameAssetRef(ref: Record<string, unknown>, stored: MeshAssetRef): boolean {
  const bounds = ref['bounds'] as Record<string, unknown>;
  return (
    ref['triangles'] === stored.triangles &&
    ref['vertices'] === stored.vertices &&
    sameVec3(bounds['min'], stored.bounds.min) &&
    sameVec3(bounds['max'], stored.bounds.max)
  );
}

/** `meshSource` (positive unit scale, known format) and `faceGroups` (ranges inside the triangle count) of a mesh entity (07 MSH). */
function meshProvenanceProblem(v: Record<string, unknown>, triangleCount: number): string | null {
  const source = v['meshSource'];
  if (source !== undefined) {
    if (
      !isRecord(source) ||
      !MESH_SOURCE_FORMATS.has(source['format']) ||
      !isPositiveNumber(source['unitScale']) ||
      typeof source['verified'] !== 'boolean'
    )
      return 'meshSource must be { format, unitScale > 0, verified }';
  }
  const asset = v['asset'];
  if (asset !== undefined) {
    const bounds = isRecord(asset) ? asset['bounds'] : undefined;
    if (
      !isRecord(asset) ||
      typeof asset['key'] !== 'string' ||
      !/^[0-9a-f]{64}$/.test(asset['key']) ||
      !Number.isInteger(asset['triangles']) ||
      (asset['triangles'] as number) < 0 ||
      !Number.isInteger(asset['vertices']) ||
      (asset['vertices'] as number) < 0 ||
      !isRecord(bounds) ||
      !isVec3(bounds['min']) ||
      !isVec3(bounds['max'])
    )
      return 'asset must be { key (64 hex), triangles, vertices, bounds: { min, max } }';
    // The reference is trusted for bounds and for the size limit; where this machine holds the asset its manifest is the truth.
    const stored = getMeshAssetPort()?.manifest(asset['key']) ?? null;
    if (stored !== null && !sameAssetRef(asset, stored))
      return `MESH_ASSET_REF_MISMATCH: asset ${asset['key'].slice(0, 12)}... is recorded with other triangles, vertices or bounds than this machine's store holds`;
  }
  const groups = v['faceGroups'];
  if (groups === undefined) return null;
  const limit = isRecord(asset) && Number.isInteger(asset['triangles']) ? (asset['triangles'] as number) : triangleCount;
  const valid =
    Array.isArray(groups) &&
    groups.every(
      (group) =>
        isRecord(group) &&
        typeof group['id'] === 'string' &&
        (group['fit'] === undefined || (isRecord(group['fit']) && PRIMITIVE_TYPES.has(group['fit']['type']))) &&
        Array.isArray(group['faces']) &&
        group['faces'].every(
          (range) =>
            Array.isArray(range) &&
            range.length === 2 &&
            Number.isInteger(range[0]) &&
            Number.isInteger(range[1]) &&
            (range[0] as number) >= 0 &&
            (range[0] as number) <= (range[1] as number) &&
            (range[1] as number) <= limit,
        ),
    );
  return valid
    ? null
    : 'faceGroups must be [{ id, faces: [[start, end], ...], fit? }] with ranges inside the triangle count and a known fit type';
}

function meshProblem(v: Record<string, unknown>): string | null {
  const mesh = v['mesh'];
  if (!isRecord(mesh)) return 'mesh must be { positions, indices }';
  const { positions, indices } = mesh;
  if (!Array.isArray(positions) || positions.length % 3 !== 0 || !positions.every(isFiniteNumber))
    return 'mesh.positions must be a flat array of finite numbers (length divisible by 3)';
  const vertexCount = positions.length / 3;
  if (!Array.isArray(indices) || indices.length % 3 !== 0 || indices.length / 3 > MAX_IMPORT_TRIANGLES)
    return `mesh.indices must be a flat array of triangle indices (at most ${MAX_IMPORT_TRIANGLES} triangles)`;
  if (!indices.every((i) => Number.isInteger(i) && (i as number) >= 0 && (i as number) < vertexCount))
    return `mesh.indices must be integers in [0, ${vertexCount})`;
  const vertexColors = v['vertexColors'];
  if (
    vertexColors !== undefined &&
    (!Array.isArray(vertexColors) ||
      vertexColors.length !== positions.length ||
      !vertexColors.every((c) => isFiniteNumber(c) && c >= 0 && c <= 255))
  )
    return 'vertexColors must be 3 numbers in [0, 255] per mesh vertex';
  const attributes = meshAttributeProblem(mesh, vertexCount);
  if (attributes !== null) return attributes;
  const provenance = meshProvenanceProblem(v, indices.length / 3);
  if (provenance !== null) return provenance;
  const problem = v['brep'] === undefined ? null : validateShapeRecipe(v['brep'], validateEntityValue);
  if (problem !== null) return `brep recipe invalid — ${problem}`;
  const slab = v['stepSlab'] === undefined ? null : validateShapeRecipe(v['stepSlab'], validateEntityValue);
  return slab === null ? null : `stepSlab recipe invalid — ${slab}`;
}

function textProblem(v: Record<string, unknown>): string | null {
  if (typeof v['content'] !== 'string' || v['content'] === '') return 'content must be a non-empty string';
  const anchor = v['anchor'];
  return anchor === undefined || anchor === 'left' || anchor === 'center' || anchor === 'right'
    ? null
    : "anchor must be 'left' | 'center' | 'right'";
}

const DIMENSION_KINDS: ReadonlySet<unknown> = new Set(['linear', 'aligned', 'radial', 'diameter', 'angular']);

function dimensionProblem(v: Record<string, unknown>): string | null {
  if (!DIMENSION_KINDS.has(v['dimensionKind'])) return "dimensionKind must be 'linear' | 'aligned' | 'radial' | 'diameter' | 'angular'";
  const ids = v['entityIds'];
  if (!Array.isArray(ids) || ids.length > 3 || !ids.every((x) => typeof x === 'string'))
    return 'entityIds must be up to 3 entity id strings';
  if (v['offset'] !== undefined && !isFiniteNumber(v['offset'])) return 'offset must be a finite number';
  const precision = v['precision'];
  if (
    precision !== undefined &&
    !(Number.isInteger(precision) && (precision as number) >= 0 && (precision as number) <= MAX_DISPLAY_PRECISION)
  )
    return `precision must be an integer 0..${MAX_DISPLAY_PRECISION}`;
  if (v['tolerance'] !== undefined && typeof v['tolerance'] !== 'string') return 'tolerance must be a string';
  if (v['label'] !== undefined && typeof v['label'] !== 'string') return 'label must be a string';
  return dimensionRefProblem(v);
}

/** Kind-specific structural checks (message tail after `entity <id> (<kind>): `); exhaustive over `EntityKind`. */
const KIND_PROBLEMS: Readonly<Record<EntityKind, (v: Record<string, unknown>) => string | null>> = {
  box: sizeProblem,
  wedge: sizeProblem,
  cylinder: noProblem,
  sphere: noProblem,
  cone: noProblem,
  torus: noProblem,
  pyramid: noProblem,
  extrusion: (v) =>
    firstProblem(finiteField('depth')(v), pointListProblem(v, 'profile', 3, MAX_STORED_PROFILE_POINTS), curvesProblem(v['curves'])),
  revolution: revolutionProblem,
  sweep: sweepProblem,
  loft: loftProblem,
  nurbs_curve: (v) => firstProblem(nurbsCurveProblem(v['curve'], 'curve'), helixProblem(v['analytic'], 'analytic')),
  nurbs_surface: (v) => firstProblem(nurbsSurfaceProblem(v['surface'], 'surface'), surfaceTrimsProblem(v['trims'], v['surface'])),
  subdivision: subdivisionProblem,
  image: imageProblem,
  mesh: meshProblem,
  line: (v) => firstProblem(vec2Problem(v, 'start'), vec2Problem(v, 'end')),
  // uncapped: DXF import and offset_2d write polylines of any length (the file size already bounds a document)
  polyline: (v) => firstProblem(pointListProblem(v, 'points', 2, Number.POSITIVE_INFINITY), closedFlagProblem(v)),
  spline: (v) => firstProblem(pointListProblem(v, 'points', 2, MAX_SPLINE_CONTROL_POINTS), closedFlagProblem(v)),
  region: regionProblem,
  arc: (v) => firstProblem(vec2Problem(v, 'center'), arcAngleField('startAngle')(v), arcAngleField('endAngle')(v)),
  circle: (v) => vec2Problem(v, 'center'),
  ellipse: (v) => vec2Problem(v, 'center'),
  rectangle: noProblem,
  point: noProblem,
  light: lightFieldsProblem,
  camera: cameraFieldsProblem,
  text: textProblem,
  dimension: dimensionProblem,
  instance: (v) => {
    const componentId = v['componentId'];
    if (typeof componentId !== 'string' || componentId.length === 0)
      return `componentId must be a non-empty string, got ${String(componentId)}`;
    if (v['scale'] === undefined) return null;
    const problem = tupleProblem(v, 'scale', isFiniteNumber, 'a finite number');
    return problem?.startsWith('scale must') ? `${problem} when present` : problem;
  },
};

/** First problem of a Material entry, or null. */
export function validateMaterialValue(name: string, v: unknown): string | null {
  if (!isRecord(v)) return `material '${name}' is not an object`;
  const { density, color, metalness, roughness } = v;
  const record = v['record'];
  if (record !== undefined) {
    const recordIssue = recordProblem(name, record);
    if (recordIssue !== null) return recordIssue;
  }
  // a record may have no density value yet (0); a legacy material always has one
  if (!isPositiveNumber(density) && !(record !== undefined && density === 0))
    return `material '${name}': density must be finite and > 0, got ${String(density)}`;
  if (!isHexColor(color)) return `material '${name}': color '${String(color)}' is not a valid hex color (#rrggbb)`;
  const isUnit = (x: unknown): boolean => isFiniteNumber(x) && x >= 0 && x <= 1;
  if (!isUnit(metalness)) return `material '${name}': metalness must be a finite number in [0, 1], got ${String(metalness)}`;
  if (!isUnit(roughness)) return `material '${name}': roughness must be a finite number in [0, 1], got ${String(roughness)}`;
  const source = v['source'];
  if (source !== undefined && (typeof source !== 'string' || source.trim().length === 0))
    return `material '${name}': source must be a non-empty string`;
  const grade = v['grade'];
  if (grade !== undefined && grade !== 'A' && grade !== 'B' && grade !== 'C') return `material '${name}': grade must be 'A', 'B' or 'C'`;
  if (v['propertyModels'] !== undefined) {
    const models = storedModelsProblem(name, v['propertyModels'], formHash);
    if (models !== null) return models;
  }
  if (v['materialModels'] !== undefined || v['constitutiveSets'] !== undefined || v['defaultConstitutiveSet'] !== undefined) {
    const laws = storedMaterialModelsProblem(
      name,
      v['materialModels'],
      v['constitutiveSets'],
      v['defaultConstitutiveSet'],
      v['propertyModels'],
    );
    if (laws !== null) return laws;
  }
  if (v['appearance'] !== undefined) {
    const problem = appearanceShapeProblem(`material '${name}'.appearance`, v['appearance']);
    if (problem !== null) return problem;
  }
  const finish = v['finish'];
  if (finish === undefined) return null;
  if (!isRecord(finish) || !(FINISH_PATTERNS as readonly unknown[]).includes(finish['pattern']))
    return `material '${name}': finish.pattern must be one of ${FINISH_PATTERNS.join(', ')}`;
  if (!isPositiveNumber(finish['scale'])) return `material '${name}': finish.scale must be finite and > 0`;
  if (finish['color2'] !== undefined && !isHexColor(finish['color2'])) return `material '${name}': finish.color2 must be a #rrggbb colour`;
  const inRange = (x: unknown, max: number): boolean => x === undefined || (isFiniteNumber(x) && x >= 0 && x <= max);
  if (!inRange(finish['normalStrength'], 2) || !inRange(finish['clearcoat'], 1))
    return `material '${name}': finish normalStrength must be in [0, 2] and clearcoat in [0, 1]`;
  return null;
}

/** First problem of a Parameter entry, or null. */
export function validateParameterValue(name: string, v: unknown): string | null {
  if (!isRecord(v)) return `parameter '${name}' is not an object`;
  if (typeof v['name'] !== 'string') return `parameter '${name}': name field must be a string`;
  if (typeof v['expression'] !== 'string') return `parameter '${name}': expression must be a string`;
  if (typeof v['value'] !== 'number') return `parameter '${name}': value must be a number`;
  return null;
}
