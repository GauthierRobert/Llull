/**
 * render_view — pure SVG renderer for the "AI vision loop".
 *
 * Renders the document to a self-contained SVG string using pure math and string building. No three.js, no DOM, no React. The document
 * coordinate convention is Z-up throughout: +X right, +Y forward, +Z up. This matches the model/types.ts entity contracts (box, cone,
 * pyramid, wedge, extrusion are all Z-up).
 */

import type { CommandResult, ExecutionContext } from '../types';
import { defineCommand, vec3, z } from '../schema';
import { escapeXml } from '../../lib/escapeXml';
import type { ViewName } from './camera';
import { renderDocument } from './scene';
import { composeOverlays } from './overlays';
import { appendCageNetOverlays, overlayKinds } from './overlayCage';
import { orderedEntities } from '../entity/entityOps';
import { appendBeforeClose } from './svg';
import { renderNotes, resolveRenderOptions } from './options';
import { siteLightOf, skyNote, sunShadowNote } from './siteLight';
import { surfaceShadingOf } from './surfaceShading';
import { buildTurntableSvg, buildIsolateSvg, buildSectionSvg } from './multiPass';
import { is2D } from '../../model/types';
import { reviewRejection } from '../review/reviewModel';
import { prepareView, viewParams } from './viewRequest';
import { lookParams } from './lookParams';
import { setupLook } from './lookSetup';
import { applyReviewStyle, resolveReviewStyle, reviewParams, sectionBoxCut } from './reviewStyle';
import { computeSceneSnapshot } from '../inspect/scene';
import { reviewData } from './reviewData';
import { MAX_RENDER_SAMPLES, renderSamples } from './viewVisibility';
import type { CadDocument } from '../../model/types';
import type { RenderViewData } from './types';
import { cutKeep, overlayOptionsParams, resolveOverlayOptions } from './overlayOptions';
import { clamp } from '../../lib/clamp';
import { withExplodedPositions } from '../../geometry/explodedOffsets';
import { routeOverBudget } from './renderViewRouting';
import { withDefaultRenderer } from './defaultRenderer';
import { dataTimeParam, paintLive, withLiveWarnings } from '../twin/paintLive';
import { codedRejection } from '../noop';

/** `doc` without its 2D entities (read-only view for rendering; the input is untouched). */
function withoutEntities2D(doc: CadDocument): CadDocument {
  const entities = Object.fromEntries(Object.entries(doc.entities).filter(([, e]) => !is2D(e)));
  return { ...doc, entities, order: doc.order.filter((id) => id in entities) };
}

/** One overlay kind: refused unless core or an installed plugin registered it (the list is the installed plugins', so it is checked when the command runs). */
const overlayKind = z
  .string()
  .refine((kind) => overlayKinds().includes(kind), {
    message: 'unknown overlay kind (built in: cage, net; others come from installed plugins)',
  });

const clampPixels = (value: number | undefined, fallback: number): number => clamp(Math.round(value ?? fallback), 64, 2000);

interface CageNetRequest {
  readonly svg: string;
  readonly doc: CadDocument;
  readonly base: RenderViewData;
  readonly scene: CadDocument;
  readonly kinds: string[];
  readonly isolate: string | string[] | undefined;
  readonly cut: Parameters<typeof cutKeep>[0];
  readonly dim: boolean;
  readonly options: Readonly<Record<string, unknown>>;
  readonly ctx: ExecutionContext | undefined;
}

/** The cage / net / plugin overlay layers over the picture: the new svg, their stats and the summary sentences they add. */
function drawCageNet(request: CageNetRequest): { svg: string; overlays: RenderViewData['overlays']; summary: string } {
  const { kinds, ctx } = request;
  const isolated = request.isolate === undefined ? undefined : typeof request.isolate === 'string' ? [request.isolate] : request.isolate;
  const keep = cutKeep(request.cut);
  const drawn = appendCageNetOverlays(request.svg, request.doc, request.base, orderedEntities(request.scene), kinds, isolated, {
    ports: { pointClouds: ctx?.pointClouds ?? null, flowFiles: ctx?.flowFiles ?? null },
    options: request.options,
    ...(keep === undefined ? {} : { cutKeep: keep }),
    ...(request.dim ? { dim: true } : {}),
  });
  let summary = '';
  for (const kind of kinds) {
    const note = drawn.stats[kind]?.detail?.['note'];
    if (typeof note === 'string') summary += ` Overlay ${kind}: ${note}`;
    const failed = drawn.stats[kind]?.detail?.['failed'];
    if (failed !== undefined) summary += ` Overlay ${kind} failed: ${String(failed)}.`;
  }
  summary += ` Overlay: ${kinds.map((kind) => `${kind} ${drawn.stats[kind]?.entities.length ?? 0} entit${drawn.stats[kind]?.entities.length === 1 ? 'y' : 'ies'}`).join(', ')}.`;
  return { svg: drawn.svg, overlays: drawn.stats, summary };
}

const renderViewParams = z.object({
  view: z
    .enum(['top', 'bottom', 'front', 'back', 'left', 'right', 'iso'])
    .optional()
    .describe(
      'Camera direction. One of: "iso" (isometric — default, good for orienting in 3D), ' +
        '"top" (looking down the +Z axis), "bottom" (looking up the -Z axis), ' +
        '"front" (looking along the +Y axis), "back" (looking along the -Y axis), ' +
        '"left" (looking along the +X axis), "right" (looking along the -X axis). Omit for the default "iso" view.',
    ),
  width: z.number().optional().describe('Output image width in pixels. Clamped to [64, 2000]. Default: 800.'),
  height: z.number().optional().describe('Output image height in pixels. Clamped to [64, 2000]. Default: 600.'),
  turntable: z
    .object({
      frames: z.number().int().describe('Number of frames (1..12). Each frame is a separate rotated view stitched into one wide strip.'),
    })
    .optional()
    .describe(
      'Produce a horizontal strip of N evenly-spaced rotation frames around the Z (up) axis. ' +
        'frames: integer 1..12. When omitted, behavior is unchanged (single frame).',
    ),
  isolate: z
    .union([z.string(), z.array(z.string())])
    .optional()
    .describe(
      'Entity id (or array of ids) to highlight. All other entities are rendered ' +
        'dimmed/desaturated; the specified id(s) are shown at full color.',
    ),
  section: z
    .object({
      axis: z.enum(['x', 'y', 'z']).describe('Axis normal to the cut plane: "x", "y", or "z".'),
      offset: z.number().describe('World-space position of the cut plane along the axis.'),
    })
    .optional()
    .describe(
      'Render a section-plane view: entities on the negative side of the cut plane are dimmed; ' +
        'a colored dashed line marks the cut. axis: "x"|"y"|"z"; offset: world-space position of the plane.',
    ),
  zoom: z
    .number()
    .optional()
    .describe('Magnification of the framed scene, clamped to [0.1, 50]. 1 (default) fits the whole scene; 3 shows a third of it.'),
  direction: vec3(
    'Custom viewing direction: a non-zero [x, y, z] vector pointing from the scene center toward the camera (Z-up). ' +
      'Overrides `view`; e.g. [1,-1,0.5] looks from +X/-Y above. Result `view` is "custom".',
  ).optional(),
  target: vec3(
    'World point the camera looks at (default: center of the scene bounds). Combine with `zoom` to inspect a detail.',
  ).optional(),
  title: z.string().optional().describe('Text drawn top-left of the image (max 120 characters, longer is truncated).'),
  background: z
    .string()
    .optional()
    .describe('Background CSS color: "#rrggbb", "#rgb", a color name ("white") or rgb()/hsl(). Default "#1a1a2e" (dark navy).'),
  mode: z
    .enum(['raster', 'vector'])
    .optional()
    .describe(
      '"raster" (default): solids are depth-buffered per pixel (always correct occlusion, crisp outlines) and embedded as a PNG in the SVG; ' +
        '"vector": every face is an SVG polygon sorted back to front (editable, but faces can draw through each other in dense scenes).',
    ),
  maxPolygons: z
    .number()
    .optional()
    .describe(
      'Polygon budget of vector mode, clamped to [500, 100000], default 20000 (raster mode allows at least 400000). Entities over their fair share are decimated (see data.simplifiedEntityIds); raise it for finer detail at the cost of a larger SVG.',
    ),
  cut: z
    .object({
      planes: z
        .array(
          z.object({
            normal: vec3('Plane normal [x, y, z] (any non-zero length). It points to the REMOVED side.'),
            offset: z.number().describe('Plane position: points p with dot(unitNormal, p) = offset lie on the plane.'),
          }),
        )
        .describe('1 to 6 cut planes. Each removes the half-space dot(unitNormal, p) > offset.'),
      mode: z
        .enum(['intersection', 'union'])
        .optional()
        .describe(
          '"intersection" (default): remove only the region on the cut side of ALL planes (e.g. a quadrant or octant notch). "union": remove everything on the cut side of ANY plane.',
        ),
      entityIds: z.array(z.string()).optional().describe('Entity ids to cut. Omit to cut every solid; other entities stay whole.'),
    })
    .optional()
    .describe(
      'Cutaway: clips the selected 3D solids against the planes (triangles are split exactly) and draws the exposed section as a light, hatched, outlined cap so solids do not look hollow. Rendered together with isolate/section/turntable.',
    ),
  showDimensions: z
    .boolean()
    .optional()
    .describe(
      'When true, overlay the bounding-box dimensions (W × D × H) as text labels on the image. ' +
        'Labels are placed near the bounding box edges in screen space.',
    ),
  showAxes: z
    .boolean()
    .optional()
    .describe(
      'When true (default), overlay a world-frame X/Y/Z axis triad anchored at the world origin. ' +
        'X=red, Y=green, Z=blue. A scale label (e.g. "1 mm = 42 px") is also shown. Set to false to suppress.',
    ),
  showGrid: z
    .boolean()
    .optional()
    .describe(
      'When true (default), overlay a faint ground grid on the Z=0 plane so you can judge ' +
        'object placement relative to the world origin. Set to false to suppress.',
    ),
  overlay: z
    .union([overlayKind, z.array(overlayKind).min(1)])
    .optional()
    .describe(
      '"cage": draw the cage of every subdivision solid (edges and vertices, over the limit surface); "net": draw the control net of every nurbs_surface (rows and columns of poles) and the control polygon of every nurbs_curve. Plugins add kinds (see the tools of their toolset; an installed plugin lists its kinds in its own command descriptions); an unregistered kind is refused as invalid params. One kind or an array of kinds. Not occluded by solids. With `isolate` only those entities get one. Not drawn in perspective, viewpoint or turntable renders (the summary says so); instances are not expanded (only the entities of the document, in document order); data.overlays reports the entity ids and the counts of segments and dots.',
    ),
  hide2D: z
    .boolean()
    .optional()
    .describe(
      'When true, 2D sketch entities (lines, arcs, circles, polylines, rectangles, text, dimensions...) are neither drawn nor counted in the framing/bounds, ' +
        'so leftover construction sketches used for extrusions do not shrink the 3D part in the frame. Default: false (2D shapes are drawn and framed).',
    ),
  sunShadows: z
    .boolean()
    .optional()
    .describe(
      "Raster mode with a site context (set_site_context): draw the sun's shadows (shadow map along the computed sun, none when the sun is below the horizon) and, when the site has groundElevation, a finite ground plane at that height that receives them. Default: true. false = lit by the sun without shadows or ground plane. Without a site context nothing changes.",
    ),
  sky: z
    .boolean()
    .optional()
    .describe(
      'Raster mode with a site context (set_site_context): fill the background (pixels no geometry covers) with the Preetham daylight sky of the computed sun (three.js Sky.js model, defaults turbidity 2, rayleigh 1, mie 0.005, mieDirectionalG 0.8; the dark night colour when the sun is below the horizon). Default: true. false = the flat background colour. Without a site context nothing changes.',
    ),
  showLabels: z
    .boolean()
    .optional()
    .describe(
      'When true, overlay per-entity id/name labels and key-point markers on the image. ' +
        'Each entity shows its name (or id) at the centroid of its key points (endpoints, center, ' +
        'corners, AABB corners for solids). Markers are color-coded by category: ' +
        'orange=point, cyan=2D curve, purple=3D solid, yellow=annotation. ' +
        'A legend appears in the top-right corner. Default: false (opt in to avoid clutter).',
    ),
  ...overlayOptionsParams,
  ...viewParams,
  ...lookParams,
  ...reviewParams,
  dataTime: dataTimeParam,
});

type RenderViewParams = z.infer<typeof renderViewParams>;

/** One render of the request; `budget` (a routed native render) replaces the polygon budget. */
function renderOnce(doc: CadDocument, params: RenderViewParams, ctx: ExecutionContext | undefined, budget?: number): CommandResult {
  const exploded = withExplodedPositions(doc);
  const unstyled = params.hide2D === true ? withoutEntities2D(exploded) : exploded;
  const resolved = resolveRenderOptions(unstyled, params);
  if ('error' in resolved) return { document: doc, summary: `render_view rejected: ${resolved.error}.`, affected: [] };
  const { options } = resolved;
  if (budget !== undefined) options.maxPolygons = budget;
  const requestedKinds = params.overlay === undefined ? [] : typeof params.overlay === 'string' ? [params.overlay] : params.overlay;
  const overlayOptions = resolveOverlayOptions(doc, params.overlayOptions, requestedKinds);
  if (!('options' in overlayOptions)) return overlayOptions;
  const view: ViewName =
    options.direction || params.viewpointId !== undefined || params.camera !== undefined ? 'custom' : (params.view ?? 'iso');
  const width = clampPixels(params.width, 800);
  const height = clampPixels(params.height, 600);
  const samples =
    params.turntable === undefined
      ? renderSamples(width, height)
      : renderSamples(width * clamp(params.turntable.frames, 1, 12), height, true);
  if (samples > MAX_RENDER_SAMPLES)
    return reviewRejection(doc, 'render_view', 'VIS_RENDER_BUDGET', `${samples} samples exceed ${MAX_RENDER_SAMPLES}`, [], ['width']);
  const reviewed = resolveReviewStyle(doc, params);
  if ('code' in reviewed) return reviewRejection(doc, 'render_view', reviewed.code, reviewed.message, [], reviewed.paths);
  const { style } = reviewed;
  const presentation = setupLook(doc, params, style.highlight, options, { width, height });
  if ('code' in presentation) return reviewRejection(doc, 'render_view', presentation.code, presentation.message, [], presentation.paths);
  const styled = applyReviewStyle(unstyled, style, ctx, options.background ?? undefined);
  const scene = styled.scene;
  const shading = surfaceShadingOf(scene, ctx);
  if (shading !== undefined) options.shading = shading;
  if (style.box !== null) options.cut = sectionBoxCut(style.box);
  if (styled.memberView !== undefined) options.memberView = styled.memberView;
  if (styled.hiddenTotal > 0) options.frame = computeSceneSnapshot(unstyled).bounds;
  const setup = prepareView(unstyled, params, options, width, height, ctx);
  if ('code' in setup) return reviewRejection(doc, 'render_view', setup.code, setup.message, [], setup.paths);
  const { perspective, finish } = setup;
  const base = renderDocument(scene, view, width, height, options);
  const notes = [
    renderNotes(base, options.cut),
    siteLightOf(unstyled)?.note ?? '',
    sunShadowNote(options.light, base.sunShadows, options.mode !== 'vector'),
    skyNote(options.light, options.mode !== 'vector'),
  ]
    .filter((n) => n !== '')
    .join(' ');
  const reviewNotes = [
    ...presentation.notes,
    styled.summary,
    ...style.notes,
    ...(style.box === null ? [] : [`Section box ${style.box.id} applied.`]),
  ].filter((n) => n !== '');
  const withNotes = (text: string): string => [text, notes, ...reviewNotes].filter((n) => n !== '').join(' ');
  const withReview = (data: RenderViewData): RenderViewData => ({
    ...data,
    ...presentation.data,
    ...reviewData(styled, style, data, !params.turntable),
  });
  const decorate = (svg: string): string => {
    const captions = [
      params.title === undefined
        ? ''
        : `  <text x="8" y="44" font-family="sans-serif" font-size="16" font-weight="bold" fill="#e8e8f4" stroke="#1a1a2e" stroke-width="3" paint-order="stroke">${escapeXml(params.title.slice(0, 120))}</text>`,
      options.cut
        ? `  <text x="${width - 8}" y="${height - 10}" text-anchor="end" font-family="monospace" font-size="11" fill="#ffb060">CUTAWAY (${options.cut.mode}, ${options.cut.planes.length} plane(s))</text>`
        : '',
    ].filter((c) => c !== '');
    return captions.length === 0 ? svg : appendBeforeClose(svg, captions.join('\n'));
  };
  if (params.turntable) {
    const frames = clamp(params.turntable.frames, 1, 12);
    const strip = buildTurntableSvg(scene, frames, view, width, height, options);
    const dropped = params.overlay === undefined ? '' : ' Overlay not drawn on a turntable strip.';
    return finish(
      doc,
      withNotes(`Rendered turntable strip: ${frames} frame(s), ${strip.width}×${height}.${dropped}`),
      withReview({ ...base, width: strip.width, svg: decorate(strip.svg) }),
    );
  }
  let svg = base.svg;
  const plural = base.entityCount === 1 ? 'y' : 'ies';
  let summary = `Rendered ${view} view: ${base.entityCount} entit${plural}, ${width}×${height}.`;
  if (params.isolate !== undefined) {
    const ids = typeof params.isolate === 'string' ? [params.isolate] : params.isolate;
    svg = buildIsolateSvg(scene, ids, view, width, height, options);
    summary = `Rendered isolated view: ${ids.length} entity/entities highlighted, ${width}×${height}.`;
  } else if (params.section) {
    const { axis, offset } = params.section;
    svg = buildSectionSvg(scene, axis, offset, view, width, height, options);
    summary = `Rendered section view: cut at ${axis}=${offset}, ${width}×${height}.`;
  }
  svg = composeOverlays(svg, base, scene, {
    showDimensions: !perspective && params.showDimensions === true,
    showAxes: !perspective && (params.showAxes ?? !presentation.figure),
    showGrid: !perspective && (params.showGrid ?? !presentation.figure),
    showLabels: !perspective && params.showLabels === true,
  });
  const kinds = requestedKinds;
  let overlays: RenderViewData['overlays'];
  if (kinds.length > 0 && perspective) summary += ` Overlay ${kinds.join(' + ')} not drawn: it needs an orthographic view.`;
  else if (kinds.length > 0) {
    const drawn = drawCageNet({
      svg,
      doc,
      base,
      scene,
      kinds,
      isolate: params.isolate,
      cut: options.cut,
      dim: style.highlight !== null,
      options: overlayOptions.options,
      ctx,
    });
    svg = drawn.svg;
    overlays = drawn.overlays;
    summary += drawn.summary;
  }
  return finish(doc, withNotes(summary), withReview({ ...base, svg: decorate(svg), ...(overlays === undefined ? {} : { overlays }) }));
}

/**
 * @affects nothing — read-only; document returned unchanged, affected:[]
 * @invariant data.svg is a self-contained <svg> string; document === input doc (referential equality)
 * @invariant turntable wins over isolate over section; turntable output carries no overlays
 * @failure width/height clamped to [64, 2000]; turntable.frames clamped to [1, 12]
 */
export const renderView = defineCommand({
  name: 'render_view',
  annotations: { readOnly: true },
  description:
    'Render the document to a self-contained SVG image string so an AI agent can SEE the scene and self-correct. ' +
    'Returns the unchanged document plus a `data` object containing: `svg` (complete SVG string), ' +
    '`view` (resolved view name), `width`, `height`, `entityCount`, `bounds` (world AABB or null), ' +
    'and `camera` ({position, target, up}). ' +
    'Choose `view` to orient the render: "iso" (default isometric), "top", "bottom", "front", "back", ' +
    '"left", or "right" (all orthographic). ' +
    'Adjust `width`/`height` (pixels, clamped to [64, 2000], default 800×600) for resolution. ' +
    'Solids are flat-Lambert shaded and depth-buffered per pixel (mode "raster", default: a PNG inside the SVG, outlines at creases and part boundaries) or drawn as sorted SVG polygons (mode "vector"); 2D shapes are stroked paths. ' +
    'Camera: `zoom` (>1 magnifies), `direction` ([x,y,z] vector from the scene toward the camera, overrides `view`), ' +
    '`target` (point to look at). `title` draws text top-left, `background` sets the image color. ' +
    'Cutaway: `cut` clips solids (triangles are split, not dropped) and draws the section as a hatched cap, ' +
    'e.g. remove the quadrant x>0,y<0 with planes [{normal:[1,0,0],offset:0},{normal:[0,-1,0],offset:0}] and mode "intersection". ' +
    'Large scenes are never silently truncated: the polygon budget (`maxPolygons`) is shared fairly between entities, ' +
    'and `data.simplifiedEntityIds` / `data.skippedEntityIds` / `data.polygonCount` report what was reduced. ' +
    'Enrichments: turntable (multi-frame strip), isolate (highlight entities), section (cut-plane view), ' +
    'showDimensions (bbox labels), showAxes (world triad, default on), showGrid (ground grid, default on), ' +
    'showLabels (entity id/name labels + key-point markers, default off), overlay ("cage": the cage edges and vertices of subdivision solids, "net": the control net of nurbs_surface sheets and the control polygon of nurbs_curve entities, drawn over the picture, not occluded; one kind or an array of both; with `isolate` only the isolated entities; orthographic views only). The active exploded view (set_active_exploded_view) is drawn like the viewport: parts at their exploded positions. ' +
    'Plugin overlay kinds take their options in `overlayOptions` ({ <kind>: options }; per-kind options: see the plugin tool docs); what a kind drew is in data.overlays.<kind>.detail. ' +
    'OVER BUDGET (the polygon budget decimated or skipped entities): a PLAIN request (none of turntable, isolate, section, cut, overlay, viewpointId, camera, colourProfileId / sectionBoxId / review shading, hide2D, mode "vector", projection, fovDeg, title, showLabels, showDimensions or an explicit renderer) is drawn by the open desktop viewport when the host has one (`--app`: all geometry, perspective, app lighting; data.routedTo "viewport"), else by the native GPU raster when the scene has at most 1,000,000 polygons (data.routedTo "raster"; provisional limit), else the best effort stays with the warning RENDER_BUDGET_EXCEEDED and data.drawnShare (share of polygons drawn) in data.warnings. A routed picture is not a reference: data.deterministic false, no svgSha256; the summary says how it differs. Pass renderer "reference" for the TypeScript raster (svgSha256) and only the warning. RENDERER: the native GPU raster by default when the host has llull-compute (a picture: no svgSha256); renderer "reference" for anything reproducible. ' +
    'Camera entity: `camera` (an add_camera id) renders a perspective view from that camera (data.cameraId; unknown id SCENE_CAMERA_NOT_FOUND, another kind SCENE_NOT_A_CAMERA). ' +
    'Lights (add_light) do not change this render: it stays the technical raster; lights and cameras are not drawn or framed, and are used by the viewport and by render_realistic (the path-traced illustration). ' +
    'Look: `look` "presentation" (raster mode) draws a deterministic figure look for reports and reviews: light neutral parts with one accent colour (`accentEntityIds`, `accentColor`), studio lighting, ambient occlusion, dark outlines, contact shadows (`contactShadow`) and a grey gradient background; default "engineering" is the technical picture, unchanged (data.look and data.lookVersion name the presentation look; the native renderer draws it on the CPU twin). ' +
    'Does NOT modify the document; `affected` is always [].',
  params: renderViewParams,
  run: (doc, params, ctx): CommandResult => {
    const painted = paintLive(doc, params.dataTime, ctx);
    if ('code' in painted)
      return codedRejection(
        doc,
        'render_view',
        painted.code,
        painted.message,
        'pass dataTime as 2026-11-28T10:00:00Z or epoch milliseconds',
      );
    const scene = painted.document;
    const drawn: typeof renderOnce =
      scene === doc ? renderOnce : (_doc, p, c, budget) => ({ ...renderOnce(scene, p, c, budget), document: doc });
    // the host runs a command that waits for a viewport frame twice (pending, then with the frame): the first render is a pure function of (document, params)
    const first = (): CommandResult => withDefaultRenderer(params, ctx, (chosen) => drawn(doc, chosen, ctx));
    const rendered =
      ctx?.resolveMemo?.once(
        scene,
        `render_view:${JSON.stringify(params)}`,
        first,
        (r) => String(r.data === undefined ? '' : (r.data as { svg?: string }).svg).length,
      ) ?? first();
    const routed = routeOverBudget(scene, params, ctx, rendered, renderOnce);
    return withLiveWarnings(scene === doc ? routed : { ...routed, document: doc }, painted.warnings);
  },
});
