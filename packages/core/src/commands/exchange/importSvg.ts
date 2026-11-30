/**
 * @affects creates the SVG's 2D entities (line, polyline, rectangle, circle, ellipse, arc, spline, region) and, with layersFromGroups, one layer per top-level group
 * @invariant user units → physical size (width / height + viewBox, px = 1/96 in) → document units, y flipped (SVG y-down → y-up) about the viewBox bottom; transforms composed down groups
 * @invariant exact where llull has the kind: lines, arcs, circles, ellipses, rectangles; a closed outline with curves is a `region` keeping its curves, usable by extrude_profile: lines, circular arcs, cubic Béziers and elliptic arcs (exact quarter-ellipse segments for each whole quarter turn, one cubic Bézier for a partial remainder, approximate to ~3e-4); region holes follow the nonzero fill rule (opposite winding) unless fill-rule=evenodd; whole-import work past a budget leaves outlines as unvalidated closed polylines
 * @invariant an open curved run is a spline through 8 samples per piece (approximate: llull has no Bézier entity); text, images, gradients, clip paths and unresolved <use> are skipped and named
 * @failure not SVG / XML error / over a limit (size, depth, elements, path commands, curve sample points, shapes) -> SVG_IMPORT_* refusal (SVG_IMPORT_TOO_COMPLEX included), document unchanged
 * @failure nothing drawable -> no-op, affected:[]
 */

import { type CadDocument, type Entity, type Layer, DEFAULT_LAYER_ID, DOCUMENT_UNITS } from '../../model/types';
import type { CommandResult } from '../types';
import { defineCommand, z } from '../schema';
import { codedRejection, noop } from '../noop';
import { nextId } from '../../lib/id';
import { primitiveEntities, type RegionBudget } from './svgEmit';
import { SVG_LIMITS, readSvgScene } from './svgScene';

const REMEDIATION: Readonly<Record<string, string>> = {
  SVG_IMPORT_TOO_LARGE: `Split the file or simplify it; the limit is ${SVG_LIMITS.maxChars} characters.`,
  SVG_IMPORT_TOO_DEEP: `Flatten the group nesting (limit ${SVG_LIMITS.maxDepth} levels).`,
  SVG_IMPORT_TOO_MANY_ELEMENTS: `Reduce the element count (limit ${SVG_LIMITS.maxElements}, expanded <use> included).`,
  SVG_IMPORT_TOO_MANY_PATH_COMMANDS: `Simplify the paths (limit ${SVG_LIMITS.maxPathCommands} path commands in total).`,
  SVG_IMPORT_TOO_COMPLEX: `Simplify the curves (limit ${SVG_LIMITS.maxSamplePoints} sample points in all).`,
  SVG_IMPORT_TOO_MANY_ENTITIES: `Import part of the drawing (limit ${SVG_LIMITS.maxEntities} shapes).`,
  SVG_IMPORT_DTD_FORBIDDEN: 'Remove the <!DOCTYPE> declaration (DTDs and entities are never read).',
  SVG_IMPORT_MALFORMED_XML: 'Fix the XML syntax of the file.',
  SVG_IMPORT_NOT_SVG: 'Pass the text of an SVG file whose root element is <svg>.',
};

interface LayerTable {
  readonly layers: Record<string, Layer>;
  readonly layerOrder: string[];
  readonly created: string[];
  idFor(name: string | null): string;
}

function layerTable(doc: CadDocument): LayerTable {
  const layers = { ...doc.layers };
  const layerOrder = [...doc.layerOrder];
  const created: string[] = [];
  const byName = new Map(Object.values(layers).map((layer) => [layer.name.toLowerCase(), layer.id]));
  return {
    layers,
    layerOrder,
    created,
    idFor(name) {
      if (name === null) return DEFAULT_LAYER_ID;
      const existing = byName.get(name.toLowerCase());
      if (existing !== undefined) return existing;
      const id = nextId('layer');
      layers[id] = { id, name, visible: true, locked: false };
      layerOrder.push(id);
      byName.set(name.toLowerCase(), id);
      created.push(name);
      return id;
    },
  };
}

export const importSvg = defineCommand({
  name: 'import_svg',
  description:
    'Import an SVG drawing as editable 2D entities: <path> (M L H V C S Q T A Z, absolute / relative), <line>, <polyline>, <polygon>, <rect> (rx / ry ' +
    'rounded corners), <circle>, <ellipse>, with `transform` (matrix, translate, scale, rotate, skewX, skewY) composed down <g> groups and simple <use>. ' +
    'Sizes follow the SVG: width / height + viewBox in px (96 dpi), mm, cm, in, pt, pc become document units (or give `sourceUnit`); SVG y-down becomes ' +
    'llull y-up about the bottom of the viewBox. Exact where llull has the kind: lines, polylines, arcs, circles, ellipses, rectangles. A closed path with ' +
    'curves becomes a region that keeps its curves, so extrude_profile id=<region> works (lines, circular arcs and quarter-ellipses are exact; cubic ' +
    'Béziers are exact curves; a partial elliptic-arc remainder is one cubic, ~3e-4 off). Several closed subpaths of one path form one region (holes) ' +
    'when they nest validly and, under the default nonzero fill rule, wind against their container (fill-rule="evenodd" accepts any nesting); otherwise ' +
    'they stay separate closed outlines. Past a whole-import work budget outlines are not validated and stay closed polylines. An open curved path becomes ' +
    'a spline sampled through its curve (approximate). Nested <svg> viewports are ignored. The colour is ' +
    'the stroke, else the fill (hex / rgb). Text, images, gradients, clip paths and filters are skipped and listed in the summary. The text is read ' +
    'safely (no DTD / entities); limits on size, nesting, elements, path commands, sampled curve points and shapes refuse with SVG_IMPORT_* and leave the document unchanged.',
  params: z.object({
    text: z.string().describe('SVG file content (UTF-8 text, root element <svg>).'),
    sourceUnit: z
      .enum(DOCUMENT_UNITS)
      .optional()
      .describe(
        'Size of one SVG user unit (viewBox unit), overriding the width / height + viewBox scale. Default: from width / height + viewBox, else px at 96 dpi.',
      ),
    layersFromGroups: z
      .boolean()
      .optional()
      .describe(
        'Put each top-level <g> with an id (or inkscape:label) on its own layer of that name (created when missing). Default false: everything on the default layer.',
      ),
  }),
  run: (doc, { text, sourceUnit, layersFromGroups }): CommandResult => {
    const scene = readSvgScene(text, { sourceUnit, documentUnit: doc.units, layersFromGroups: layersFromGroups === true });
    if (!scene.ok)
      return codedRejection(doc, 'import_svg', scene.code, scene.message, REMEDIATION[scene.code] ?? 'see the command description');
    const table = layerTable(doc);
    const entities: Record<string, Entity> = { ...doc.entities };
    const order = [...doc.order];
    const affected: string[] = [];
    const counts = new Map<string, number>();
    const budget: RegionBudget = { pairs: 0 };
    for (const item of scene.items) {
      const look = { layerId: table.idFor(item.layer), color: item.color ?? '#4a90d9', name: item.name };
      for (const { entity, label } of primitiveEntities(item.primitive, look, budget)) {
        entities[entity.id] = entity;
        order.push(entity.id);
        affected.push(entity.id);
        counts.set(label, (counts.get(label) ?? 0) + 1);
        if (affected.length > SVG_LIMITS.maxEntities)
          return codedRejection(
            doc,
            'import_svg',
            'SVG_IMPORT_TOO_MANY_ENTITIES',
            `more than ${SVG_LIMITS.maxEntities} entities`,
            REMEDIATION['SVG_IMPORT_TOO_MANY_ENTITIES'] as string,
          );
      }
    }
    const skipped = [...scene.skipped].map(([what, count]) => `${count} ${what}`);
    if (affected.length === 0)
      return noop(doc, `import_svg: nothing importable${skipped.length > 0 ? ` (skipped ${skipped.join(', ')})` : ''}.`);
    const notes = [
      table.created.length > 0 ? `new layers: ${table.created.join(', ')}` : '',
      skipped.length > 0 ? `skipped ${skipped.join(', ')}` : '',
    ].filter((n) => n !== '');
    return {
      document: { ...doc, entities, order, layers: table.layers, layerOrder: table.layerOrder },
      summary:
        `Imported SVG (${scene.scale}; y flipped, ${doc.units}): ${[...counts].map(([label, count]) => `${count} ${label}`).join(', ')}.` +
        (notes.length > 0 ? ` ${notes.join('; ')}.` : ''),
      affected,
    };
  },
});
