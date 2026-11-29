import type { CadDocument, Entity, ImageEntity } from '../../model/types';
import { isSceneObject } from '../../model/sceneKinds';
import { ORIGIN, centroid3 } from '../../lib/vec3';
import { computeSceneSnapshot } from '../inspect/scene';
import { boundsCenter, boundsRadius } from '../../geometry/bounds';
import type { PreDepthPolygon, Polygon3D, RenderOptions, RenderViewData } from './types';
import { type ViewName, cameraForView, cameraBasis, projectPoint } from './camera';
import { tessellateEntity } from './polygons';
import { DEFAULT_BACKGROUND, buildSvg } from './svg';
import { appendAnnotationText, dimensionStrokes } from './annotations';
import { makeProjector } from './camera';
import { MAX_POLYGONS, applyBudget, type EntityPolygons } from './budget';
import { cutEntityPolygons, unitPlanes } from './clip';
import { splitForDepth } from './depthSplit';
import { withSunPlan } from './sunShadows';
import { expandInstance } from '../../geometry/instanceExpansion';
import { eachArrayMemberInstance } from '../../geometry/instanceArrayScene';
import { orderedEntities } from '../entity/entityOps';

/** Every entity in document order, then every shown member of every instance array (`arrayId` set), after `memberView`. */
function* sceneRoots(
  doc: CadDocument,
  memberView: RenderOptions['memberView'],
): Generator<{ readonly e: Entity; readonly arrayId: string | null }> {
  for (const e of orderedEntities(doc)) yield { e, arrayId: null };
  for (const { arrayId, member } of eachArrayMemberInstance(doc)) {
    const shown = memberView === undefined ? member : memberView(member);
    if (shown !== null) yield { e: shown, arrayId };
  }
}

/** The budget fields of the result: the id lists cut at `MAX_LISTED_IDS` (with the full counts when cut) and the estimated polygon total. */
function budgetIds(
  fitted: ReturnType<typeof applyBudget>,
  unexpandedIds: readonly string[],
  unexpandedCount: number,
  unexpandedPolygons: number,
): Pick<RenderViewData, 'simplifiedEntityIds' | 'simplifiedEntityCount' | 'skippedEntityIds' | 'skippedEntityCount' | 'polygonTotal'> {
  const skippedCount = fitted.skippedEntityIds.length + unexpandedCount;
  return {
    simplifiedEntityIds: fitted.simplifiedEntityIds.slice(0, MAX_LISTED_IDS),
    ...(fitted.simplifiedEntityIds.length > MAX_LISTED_IDS ? { simplifiedEntityCount: fitted.simplifiedEntityIds.length } : {}),
    skippedEntityIds: [...fitted.skippedEntityIds, ...unexpandedIds].slice(0, MAX_LISTED_IDS),
    ...(skippedCount > MAX_LISTED_IDS ? { skippedEntityCount: skippedCount } : {}),
    ...(fitted.simplifiedEntityIds.length + skippedCount > 0 ? { polygonTotal: fitted.totalPolygons + unexpandedPolygons } : {}),
  };
}

/** Faces longer than this fraction of the scene radius are split before the painter's sort (see depthSplit.ts). */
const DEPTH_SPLIT_FRACTION = 0.12;
/** Face budget of a raster render (each face costs its pixels, so far more fit than in vector SVG). */
const RASTER_BUDGET = 400000;
/** Most ids `simplifiedEntityIds` / `skippedEntityIds` list (a 10^5-member array must not put 10^5 ids in the result). */
const MAX_LISTED_IDS = 500;

/** Component instances nested deeper than this are not drawn (guards against reference cycles). */
const MAX_INSTANCE_DEPTH = 4;

/** `e` itself, or for an instance the baked entities of its component (recursively). */
function drawableEntities(doc: CadDocument, e: Entity, depth = 0): Entity[] {
  if (e.kind !== 'instance') return [e];
  const component = doc.components[e.componentId];
  if (!component || depth >= MAX_INSTANCE_DEPTH) return [];
  return expandInstance(e, component).flatMap((child) => drawableEntities(doc, child, depth + 1));
}

/** `e` in its assigned material's colour, as the 3D viewport shows it (the entity colour when no material is assigned). */
function withMaterialColor(doc: CadDocument, e: Entity): Entity {
  const material = e.materialId === undefined ? undefined : doc.materials[e.materialId];
  return material === undefined || material.color === e.color ? e : { ...e, color: material.color };
}

/** `e` drawn flat in `color` (a mesh's per-face colours are dropped). */
function withColorOverride(e: Entity, color: string): Entity {
  if (!('faceColors' in e) && !('vertexColors' in e)) return { ...e, color };
  const { faceColors: _faceColors, vertexColors: _vertexColors, ...rest } = e as Entity & { faceColors?: unknown; vertexColors?: unknown };
  return { ...rest, color } as Entity;
}

/** Z-up orthographic SVG render of every entity in `doc.order` and every member of every instance array (`<arrayId>#<index>`, after the entities).
 * @invariant members past the polygon cap are not expanded: they are listed in `skippedEntityIds` (the budget refusal behaviour of entities) @pure */
export function renderDocument(
  doc: CadDocument,
  view: ViewName,
  width: number,
  height: number,
  options: RenderOptions = {},
): RenderViewData {
  const snapshot = computeSceneSnapshot(doc, options.memberView);
  // Lights and cameras are not drawn, so they are not counted in the picture either.
  const entityOnlyCount = snapshot.entities.filter((summary) => !isSceneObject(summary)).length;
  const bounds = options.frame !== undefined ? options.frame : snapshot.bounds;
  const radius = bounds ? boundsRadius(bounds) : 5; // 5 frames an empty scene
  const center = options.target ?? (bounds ? boundsCenter(bounds) : ORIGIN);
  const cam = options.view?.camera ?? cameraForView(view, center, radius, options.direction);
  const basis = cameraBasis(cam);
  const orthoHalf = options.view?.orthoHalf ?? (radius * 1.2) / (options.zoom ?? 1);
  const perspective = cam.fovDeg !== undefined;
  const budget = options.maxPolygons ?? MAX_POLYGONS;
  const cut = options.cut;
  const planes = cut ? unitPlanes(cut) : [];
  const cutIds = cut?.entityIds ? new Set(cut.entityIds) : null;
  const tolerance = Math.max(radius, 1e-6) * 1e-6;
  const worldPerPx = orthoHalf / ((Math.min(width, height) / 2) * 0.9);
  const backgroundOption = options.background === undefined ? DEFAULT_BACKGROUND : options.background;
  const cutEntityIds: string[] = [];
  const items: EntityPolygons[] = [];
  const polygonCap = options.mode !== 'vector' ? Math.max(budget, RASTER_BUDGET) : budget;
  let filled = 0;
  let memberCount = 0;
  const memberPolygons = new Map<string, number>();
  const unexpandedMemberIds: string[] = [];
  let unexpandedPolygons = 0;
  let unexpandedCount = 0;
  const roots = sceneRoots(doc, options.memberView);
  for (const { e, arrayId } of roots) {
    const id = e.id;
    if (arrayId !== null) memberCount += 1;
    if (arrayId !== null && filled > polygonCap) {
      if (unexpandedMemberIds.length < MAX_LISTED_IDS) unexpandedMemberIds.push(id);
      unexpandedCount += 1;
      unexpandedPolygons += memberPolygons.get(arrayId) ?? 0;
      continue;
    }
    const override = options.colorOverrides?.[id];
    let polygons: PreDepthPolygon[] = drawableEntities(doc, e).flatMap((drawable) => [
      ...tessellateEntity(override === undefined ? withMaterialColor(doc, drawable) : withColorOverride(drawable, override)),
      ...dimensionStrokes(doc, drawable, worldPerPx, backgroundOption),
    ]);
    if (cut && (cutIds === null || cutIds.has(id))) {
      const result = cutEntityPolygons(polygons, cut, planes, tolerance);
      polygons = result.polygons;
      if (result.cut) cutEntityIds.push(id);
    }
    const shading = options.shading?.get(id);
    filled += polygons.length;
    if (arrayId !== null) memberPolygons.set(arrayId, polygons.length);
    items.push({ id, polygons: polygons.map((polygon) => ({ ...polygon, owner: id, ...(shading === undefined ? {} : { shading }) })) });
  }
  const drawnEntityCount = entityOnlyCount + memberCount;
  const raster = options.mode !== 'vector';
  // Rasterising costs per pixel, not per face: the budget only guards against pathological meshes there.
  const fitted = applyBudget(items, raster ? Math.max(budget, RASTER_BUDGET) : budget);
  const split = raster
    ? fitted.polygons
    : splitForDepth(fitted.polygons, radius * DEPTH_SPLIT_FRACTION, budget, (p) => {
        const [u, v] = projectPoint(p, cam, basis);
        return [u, v];
      });
  const polygons: Polygon3D[] = split.map((p) => {
    // Caps sit on the nearest face of their outline; everything else sorts by centroid.
    const depth = p.loops
      ? p.verts.reduce((nearest, v) => Math.min(nearest, projectPoint(v, cam, basis)[2]), Infinity)
      : projectPoint(centroid3(p.verts), cam, basis)[2];
    return { ...p, depth };
  });
  const background = backgroundOption;
  // Underlays are never capped by MAX_POLYGONS: they are one <image> each, painted first.
  const drawables = orderedEntities(doc).flatMap((e) => drawableEntities(doc, e));
  const underlays = drawables.filter((d): d is ImageEntity => d.kind === 'image');
  const rasterSettings = raster ? { radius, ...(options.pixels !== undefined ? { pixels: options.pixels } : {}) } : null;
  const caption = options.caption !== false;
  const sun = raster ? withSunPlan(options.light, polygons) : { light: options.light, report: undefined };
  const svg = buildSvg(
    polygons,
    underlays,
    cam,
    orthoHalf,
    width,
    height,
    view,
    drawnEntityCount,
    background,
    rasterSettings,
    caption,
    sun.light,
  );
  return {
    view,
    width,
    height,
    entityCount: drawnEntityCount,
    bounds,
    camera: cam,
    orthoHalf,
    polygonCount: polygons.filter((p) => !p.stroke).length,
    polygonBudget: raster ? Math.max(budget, RASTER_BUDGET) : budget,
    ...budgetIds(fitted, unexpandedMemberIds, unexpandedCount, unexpandedPolygons),
    cutEntityIds,
    ...(sun.report === undefined ? {} : { sunShadows: sun.report }),
    svg: perspective
      ? svg
      : appendAnnotationText(svg, doc, drawables, makeProjector(cam, orthoHalf, width, height), worldPerPx, background),
  };
}
