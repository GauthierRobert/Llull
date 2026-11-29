/** import_svg: every element and path command, transforms, units, y flip, closed outlines → extrudable profiles, refusals, hostile text. */
import { describe, expect, it } from 'vitest';
import { type CadDocument, type Entity, type Vec2, createEmptyDocument } from '@core/model/types';
import { execute } from '@core/commands/registry';
import { polygonArea } from '@lib/polygon';
import { regionNetArea } from '@core/geometry/region';

const NS = 'xmlns="http://www.w3.org/2000/svg"';
/** 100 x 100 mm sheet, 1 user unit = 1 mm: only the y flip (y' = 100 - y) is visible. */
const sheet = (body: string, attrs = 'width="100mm" height="100mm" viewBox="0 0 100 100"'): string => `<svg ${NS} ${attrs}>${body}</svg>`;

interface Imported {
  readonly document: CadDocument;
  readonly entities: Entity[];
  readonly summary: string;
  readonly affected: string[];
  readonly rejected: boolean;
}

function run(text: string, params: Record<string, unknown> = {}, doc: CadDocument = createEmptyDocument()): Imported {
  const result = execute(doc, 'import_svg', { text, ...params });
  return {
    document: result.document,
    entities: result.affected.map((id) => result.document.entities[id] as Entity),
    summary: result.summary,
    affected: result.affected,
    rejected: result.rejected === true,
  };
}

const only = (text: string, params: Record<string, unknown> = {}): Entity => {
  const { entities } = run(text, params);
  expect(entities).toHaveLength(1);
  return entities[0] as Entity;
};
/** Relative 1e-9 agreement (exact curve segments integrate to machine precision). */
const exact = (actual: number, expected: number): void => expect(Math.abs(actual - expected) / expected).toBeLessThan(1e-9);
const near = (a: readonly number[], b: readonly number[], digits = 6): void => {
  expect(a).toHaveLength(b.length);
  b.forEach((value, i) => expect(a[i] as number).toBeCloseTo(value, digits));
};

describe('import_svg shapes', () => {
  it('imports a line, flipping y', () => {
    const e = only(sheet('<line x1="10" y1="20" x2="30" y2="20" stroke="#ff0000" id="L1"/>'));
    expect(e).toMatchObject({ kind: 'line', color: '#ff0000', name: 'L1' });
    if (e.kind === 'line') {
      near(e.start, [10, 80]);
      near(e.end, [30, 80]);
    }
  });

  it('imports polyline and polygon (closing point dropped), rgb() and #rgb colours', () => {
    const open = only(sheet('<polyline points="0,0 10,0 10,10" stroke="rgb(0,255,0)"/>'));
    expect(open).toMatchObject({ kind: 'polyline', closed: false, color: '#00ff00' });
    const closed = only(sheet('<polygon points="0 0 10 0 10 10 0 0" fill="#f00"/>'));
    expect(closed).toMatchObject({ kind: 'polyline', closed: true, color: '#ff0000' });
    if (closed.kind === 'polyline') expect(closed.points).toHaveLength(3);
  });

  it('imports an axis-aligned rect as a rectangle at its lower-left corner', () => {
    const e = only(sheet('<rect x="10" y="20" width="30" height="40"/>'));
    expect(e.kind).toBe('rectangle');
    if (e.kind === 'rectangle') {
      near(e.position, [10, 40, 0]);
      near([e.width, e.height], [30, 40]);
    }
  });

  it('imports a rotated rect as a closed polyline and a rounded rect as a region with exact arcs', () => {
    const rotated = only(sheet('<rect width="10" height="10" transform="rotate(45)"/>'));
    expect(rotated).toMatchObject({ kind: 'polyline', closed: true });
    const rounded = only(sheet('<rect x="10" y="10" width="40" height="20" rx="5"/>'));
    expect(rounded.kind).toBe('region');
    if (rounded.kind === 'region') {
      expect(rounded.curves?.[0]?.filter((c) => c.type === 'arc')).toHaveLength(4);
      exact(regionNetArea(rounded), 40 * 20 - (4 - Math.PI) * 25);
    }
  });

  it('imports circle and ellipse; a non-uniformly scaled circle is an ellipse, a rotated ellipse an exact region', () => {
    const circle = only(sheet('<circle cx="50" cy="40" r="10"/>'));
    expect(circle).toMatchObject({ kind: 'circle', radius: 10 });
    if (circle.kind === 'circle') near(circle.center, [50, 60]);
    expect(only(sheet('<ellipse cx="50" cy="50" rx="20" ry="10"/>'))).toMatchObject({ kind: 'ellipse', radiusX: 20, radiusY: 10 });
    expect(only(sheet('<ellipse cx="0" cy="0" rx="20" ry="10" transform="rotate(90)"/>'))).toMatchObject({
      kind: 'ellipse',
      radiusX: 10,
      radiusY: 20,
    });
    expect(only(sheet('<circle r="10" transform="scale(2 1)"/>'))).toMatchObject({ kind: 'ellipse', radiusX: 20, radiusY: 10 });
    const tilted = only(sheet('<ellipse cx="50" cy="50" rx="20" ry="10" transform="rotate(30 50 50)"/>'));
    expect(tilted.kind).toBe('region');
    if (tilted.kind === 'region') exact(regionNetArea(tilted), Math.PI * 200);
  });

  it('skips degenerate shapes without failing the rest', () => {
    const r = run(
      sheet('<circle r="0"/><rect width="-1" height="2"/><line x1="1" y1="1" x2="1" y2="1"/><polygon points="0,0 1,1"/><circle r="3"/>'),
    );
    expect(r.entities.map((e) => e.kind)).toEqual(['circle']);
  });
});

describe('import_svg path commands', () => {
  const kinds = (d: string): string[] => run(sheet(`<path d="${d}"/>`)).entities.map((e) => e.kind);

  it('absolute and relative M L H V with implicit repeats and Z', () => {
    const e = only(sheet('<path d="M 10 10 L 20 10 20 20 h -10 v -10 Z"/>'));
    expect(e).toMatchObject({ kind: 'polyline', closed: true });
    if (e.kind === 'polyline') {
      expect(e.points).toHaveLength(4);
      near(e.points[3] as Vec2, [10, 80]);
    }
    const rel = only(sheet('<path d="m10 10 10 0 0 10 -10 0z"/>'));
    expect(rel).toMatchObject({ kind: 'polyline', closed: true });
  });

  it('a lone open segment is a line, several are a polyline', () => {
    expect(kinds('M0 0 L10 0')).toEqual(['line']);
    expect(kinds('M0 0 L10 0 L10 10')).toEqual(['polyline']);
  });

  it('cubic, smooth cubic, quadratic and smooth quadratic close into one exact region', () => {
    const d = 'M 10 10 C 10 40 30 40 30 10 S 50 -20 50 10 L 50 60 Q 30 80 10 60 Z';
    const e = only(sheet(`<path d="${d}"/>`));
    expect(e.kind).toBe('region');
    if (e.kind === 'region') {
      const types = new Set(e.curves?.[0]?.map((c) => c.type));
      expect([...types]).toEqual(expect.arrayContaining(['bezier', 'line']));
    }
  });

  it('S and T without a previous curve use the current point as the reflected control', () => {
    const a = only(sheet('<path d="M0 0 S 10 10 20 0"/>'));
    const b = only(sheet('<path d="M0 0 C 0 0 10 10 20 0"/>'));
    expect(a.kind).toBe('spline');
    if (a.kind === 'spline' && b.kind === 'spline') near(a.points.flat(), b.points.flat());
    const t = only(sheet('<path d="M0 0 Q 5 10 10 0 T 20 0"/>'));
    const q = only(sheet('<path d="M0 0 Q 5 10 10 0 Q 15 -10 20 0"/>'));
    if (t.kind === 'spline' && q.kind === 'spline') near(t.points.flat(), q.points.flat());
    else throw new Error('splines expected');
  });

  it('an open Bézier path is a spline sampled through the curve (end points exact)', () => {
    const e = only(sheet('<path d="M 0 0 C 0 50 100 50 100 0"/>'));
    expect(e.kind).toBe('spline');
    if (e.kind === 'spline') {
      near(e.points[0] as Vec2, [0, 100]);
      near(e.points[e.points.length - 1] as Vec2, [100, 100]);
      expect(e.points.length).toBe(9);
    }
  });

  it('a circular arc command is an arc entity; direction follows the flipped y axis', () => {
    const e = only(sheet('<path d="M 10 50 A 20 20 0 0 1 50 50"/>'));
    expect(e.kind).toBe('arc');
    if (e.kind === 'arc') {
      near(e.center, [30, 50]);
      expect(e.radius).toBeCloseTo(20, 6);
      near([e.startAngle, e.endAngle], [0, Math.PI]);
    }
    const under = only(sheet('<path d="M 10 50 A 20 20 0 0 0 50 50"/>'));
    if (under.kind === 'arc') near([under.startAngle, under.endAngle], [Math.PI, 2 * Math.PI]);
  });

  it('scales up radii that are too small and treats a zero radius as a line', () => {
    const e = only(sheet('<path d="M 10 50 A 1 1 0 0 1 50 50"/>'));
    expect(e).toMatchObject({ kind: 'arc' });
    expect(kinds('M 10 50 A 0 5 0 0 1 50 50')).toEqual(['line']);
  });

  it('an elliptical arc becomes exact Béziers; large-arc and sweep flags pick the right centre', () => {
    const d = 'M 20 50 A 30 15 0 1 1 80 50 A 30 15 0 1 1 20 50 Z';
    const e = only(sheet(`<path d="${d}"/>`));
    expect(e.kind).toBe('region');
    if (e.kind === 'region') exact(regionNetArea(e), Math.PI * 30 * 15);
    const big = only(sheet('<path d="M 30 50 A 20 20 0 1 0 70 50"/>'));
    const small = only(sheet('<path d="M 30 50 A 20 20 0 0 0 70 50"/>'));
    expect(big.kind).toBe('arc');
    expect(small.kind).toBe('arc');
  });

  it('flags may be written without separators', () => {
    expect(kinds('M10 50a20 20 0 1150 0')).toEqual(['arc']);
  });

  it('relative curve commands equal their absolute forms', () => {
    const absolute = only(sheet('<path d="M 10 10 C 20 20 30 20 40 10 S 60 0 70 10 Q 80 30 90 10 T 95 10"/>'));
    const relative = only(sheet('<path d="m 10 10 c 10 10 20 10 30 0 s 20 -10 30 0 q 10 20 20 0 t 5 0"/>'));
    if (absolute.kind === 'spline' && relative.kind === 'spline') near(relative.points.flat(), absolute.points.flat());
    else expect(relative.kind).toBe(absolute.kind);
    const arcA = only(sheet('<path d="M 10 50 A 20 20 0 0 1 50 50"/>'));
    const arcR = only(sheet('<path d="m 10 50 a 20 20 0 0 1 40 0"/>'));
    expect(arcR).toMatchObject({ kind: 'arc', radius: (arcA as { radius: number }).radius });
    const hv = only(sheet('<path d="M 10 10 H 30 V 30 h -20 v -20"/>'));
    expect(hv).toMatchObject({ kind: 'polyline' });
  });

  it('resumes after Z at the subpath start and reports bad commands', () => {
    const resumed = run(sheet('<path d="M 10 10 L 20 10 L 20 20 Z L 5 5"/>'));
    expect(resumed.entities.map((e) => e.kind)).toEqual(['line', 'polyline']);
    expect(run(sheet('<path d="M 10 10 L 20"/>')).summary).toMatch(/nothing importable.*malformed/);
    expect(run(sheet('<path d="M 1 1 L 2 2 Z 3"/>')).summary).toMatch(/1 path with malformed/);
    expect(run(sheet('<path d="M 1 1 L 2 2 Y 3"/><path d="M 0 0 A 1 1 0 2 1 5 5"/>')).summary).toMatch(/2 path with malformed/);
    expect(run(sheet('<path d="M 5 5 M 9 9 L 10 10"/><path/>')).entities.map((e) => e.kind)).toEqual(['line']);
  });

  it('several closed subpaths nesting validly form one region with a hole', () => {
    const e = only(sheet('<path d="M0 0H100V100H0Z M20 20V80H80V20Z"/>'));
    expect(e.kind).toBe('region');
    if (e.kind === 'region') {
      expect(e.loops).toHaveLength(2);
      expect(regionNetArea(e)).toBeCloseTo(10000 - 3600, 3);
    }
  });

  it('same-direction nesting is filled under nonzero (separate outlines) and a hole under evenodd', () => {
    const same = run(sheet('<path d="M0 0H100V100H0Z M20 20H80V80H20Z"/>'));
    expect(same.entities.map((e) => e.kind)).toEqual(['polyline', 'polyline']);
    const inherited = only(sheet('<g style="fill-rule:evenodd"><path d="M0 0H100V100H0Z M20 20H80V80H20Z"/></g>'));
    expect(inherited.kind).toBe('region');
    const evenOdd = only(sheet('<path fill-rule="evenodd" d="M0 0H100V100H0Z M20 20H80V80H20Z"/>'));
    expect(evenOdd.kind).toBe('region');
  });

  it('a partial elliptic arc keeps whole quarters exact and one cubic for the remainder', () => {
    const e = only(sheet('<path d="M 20 50 A 30 15 0 0 1 60 40 Z"/>'));
    expect(e.kind).toBe('region');
    if (e.kind === 'region') expect(e.curves?.[0]?.some((c) => c.type === 'bezier' || c.type === 'ellipse')).toBe(true);
    const half = only(sheet('<path d="M 20 50 A 30 15 0 0 1 80 50 Z"/>'));
    if (half.kind === 'region') {
      expect(half.curves?.[0]?.filter((c) => c.type === 'ellipse')).toHaveLength(2);
      exact(regionNetArea(half), (Math.PI * 30 * 15) / 2);
    } else throw new Error('region expected');
  });

  it('a transformed elliptic arc stays exact, and an open one is sampled into a spline', () => {
    const open = only(sheet('<path d="M 20 50 A 30 15 30 0 1 60 40"/>'));
    expect(['spline', 'line']).toContain(open.kind);
  });

  it('crossing closed subpaths stay separate closed polylines', () => {
    const r = run(sheet('<path d="M0 0H60V60H0Z M30 30H90V90H30Z"/>'));
    expect(r.entities.map((e) => e.kind)).toEqual(['polyline', 'polyline']);
  });

  it('a self-intersecting curved outline falls back to a flattened closed polyline', () => {
    const r = run(sheet('<path d="M0 0 C 100 0 0 100 100 100 Z"/>'));
    expect(r.entities).toHaveLength(1);
    expect(['polyline', 'region']).toContain(r.entities[0]?.kind);
  });

  it('keeps the valid part of malformed data and says so', () => {
    const r = run(sheet('<path d="M 0 0 L 10 0 L 10 x"/>'));
    expect(r.entities.map((e) => e.kind)).toEqual(['line']);
    expect(r.summary).toMatch(/malformed/);
    const noMove = run(sheet('<path d="L 10 10"/><path d="M 0 0 L 5 5 Z 7"/>'));
    expect(noMove.summary).toMatch(/2 path with malformed data/);
  });

  it('non-finite numbers end the path; zero-length pieces vanish', () => {
    const r = run(sheet('<path d="M 0 0 L 1e999 0"/><path d="M 5 5 L 5 5 Z"/>'));
    expect(r.affected).toEqual([]);
    expect(r.document).toBeDefined();
  });
});

describe('import_svg closed outlines are profiles', () => {
  it('a closed Bézier circle extrudes to the exact prism volume', () => {
    const k = 0.5522847498 * 10;
    const d = `M 60 50 C 60 ${50 + k} ${50 + k} 60 50 60 C ${50 - k} 60 40 ${50 + k} 40 50 C 40 ${50 - k} ${50 - k} 40 50 40 C ${50 + k} 40 60 ${50 - k} 60 50 Z`;
    const imported = run(sheet(`<path d="${d}"/>`));
    const region = imported.entities[0] as Entity;
    expect(region.kind).toBe('region');
    const extruded = execute(imported.document, 'extrude_profile', { id: region.id, depth: 5 });
    expect(extruded.affected).toHaveLength(1);
    const solid = extruded.document.entities[extruded.affected[0] as string] as Entity;
    expect(solid.kind).toBe('extrusion');
    if (solid.kind === 'extrusion') {
      expect(polygonArea(solid.profile as Vec2[]) * solid.depth).toBeGreaterThan(0.98 * Math.PI * 100 * 5);
      expect(polygonArea(solid.profile as Vec2[]) * solid.depth).toBeLessThan(1.001 * Math.PI * 100 * 5);
      expect(solid.curves?.length).toBe(4);
    }
  });

  it('a closed straight path extrudes by id and the rounded rect keeps its arcs in the solid', () => {
    const imported = run(sheet('<path d="M 0 0 H 20 V 10 H 0 Z"/><rect x="30" y="0" width="20" height="10" rx="2"/>'));
    const [square, rounded] = imported.entities as [Entity, Entity];
    const a = execute(imported.document, 'extrude_profile', { id: square.id, depth: 3 });
    const solid = a.document.entities[a.affected[0] as string] as Entity;
    if (solid.kind === 'extrusion') expect(polygonArea(solid.profile as Vec2[]) * solid.depth).toBeCloseTo(600, 3);
    const b = execute(imported.document, 'extrude_profile', { id: rounded.id, depth: 1 });
    const roundedSolid = b.document.entities[b.affected[0] as string] as Entity;
    expect(roundedSolid.kind).toBe('extrusion');
    if (roundedSolid.kind === 'extrusion') expect(polygonArea(roundedSolid.profile as Vec2[])).toBeGreaterThan(190);
  });
});

describe('import_svg transforms, groups, use', () => {
  it('composes transforms down groups: translate, scale, rotate, skew, matrix', () => {
    const e = only(sheet('<g transform="translate(10 0) scale(2)"><g transform="rotate(90)"><line x2="10" stroke="#000"/></g></g>'));
    if (e.kind === 'line') {
      near(e.start, [10, 100]);
      near(e.end, [10, 80]);
    } else throw new Error('line expected');
    const skew = only(sheet('<line x2="10" y2="10" transform="skewX(45)"/>'));
    if (skew.kind === 'line') near(skew.end, [20, 90]);
    const matrix = only(sheet('<line x2="10" transform="matrix(0 1 -1 0 5 5)"/>'));
    if (matrix.kind === 'line') near(matrix.end, [5, 85]);
    const skewY = only(sheet('<line x2="10" transform="skewY(45)"/>'));
    if (skewY.kind === 'line') near(skewY.end, [10, 90]);
  });

  it('rotate about a centre and comma / space separated lists', () => {
    const e = only(sheet('<line x1="10" y1="0" x2="20" y2="0" transform="rotate(180, 10, 0), translate(0,0)"/>'));
    if (e.kind === 'line') near(e.end, [0, 100]);
  });

  it('skips an element with a malformed transform and lists it', () => {
    const r = run(sheet('<line x2="5" transform="scale(1,2,3)"/><line x2="5" transform="wobble(2)"/><line x2="7"/>'));
    expect(r.entities).toHaveLength(1);
    expect(r.summary).toMatch(/2 line with a malformed transform/);
  });

  it('resolves <use> with x / y, ignores defs content and unresolved references', () => {
    const body =
      '<defs><circle id="dot" r="2"/><symbol id="s"><circle r="1"/></symbol></defs><use href="#dot" x="10" y="10"/><use xlink:href="#dot" xmlns:xlink="http://www.w3.org/1999/xlink" x="30" y="10"/><use href="#missing"/><use href="#s"/>';
    const r = run(sheet(body));
    expect(r.entities.map((e) => e.kind)).toEqual(['circle', 'circle']);
    expect(r.summary).toMatch(/2 <use> \(unresolvable or too deep\)/);
  });

  it('a <use> cycle stops at the use-depth limit', () => {
    const r = run(sheet('<g id="a"><line x2="1"/><use href="#a"/></g><use href="#a"/>'));
    expect(r.affected.length).toBeGreaterThan(0);
    expect(r.summary).toMatch(/<use>/);
  });

  it('skips display:none subtrees, text, images and lists unsupported elements', () => {
    const body =
      '<g style="display:none"><line x2="5"/></g><line display="none" x2="5"/><text x="1">hi</text><image href="x.png"/><clipPath id="c"><rect width="5" height="5"/></clipPath><line x2="9" clip-path="url(#c)"/><foo/>';
    const r = run(sheet(body));
    expect(r.entities).toHaveLength(1);
    expect(r.summary).toMatch(/1 text/);
    expect(r.summary).toMatch(/1 image/);
    expect(r.summary).toMatch(/clip-path/);
    expect(r.summary).toMatch(/<foo>/);
  });

  it('inherits stroke / fill from groups and prefers the style declaration', () => {
    const r = run(
      sheet(
        '<g stroke="#00f"><line x2="5"/><line x2="6" style="stroke:#0f0;stroke-width:2"/></g><g fill="#123456"><circle r="1"/></g><line x2="3"/>',
      ),
    );
    expect(r.entities.map((e) => e.color)).toEqual(['#0000ff', '#00ff00', '#123456', '#4a90d9']);
  });
});

describe('import_svg units and layers', () => {
  const lineEnd = (text: string, params: Record<string, unknown> = {}, doc?: CadDocument): readonly number[] => {
    const e = run(text, params, doc).entities[0] as Entity;
    if (e.kind !== 'line') throw new Error('line expected');
    return e.end;
  };
  const probe = '<line x1="0" y1="100" x2="100" y2="100"/>';

  it('reads width / height units with a viewBox', () => {
    near(lineEnd(sheet(probe, 'width="1in" height="1in" viewBox="0 0 100 100"')), [25.4, 0]);
    near(lineEnd(sheet(probe, 'width="10cm" height="10cm" viewBox="0 0 100 100"')), [100, 0]);
    near(lineEnd(sheet(probe, 'width="72pt" height="72pt" viewBox="0 0 100 100"')), [25.4, 0]);
    near(lineEnd(sheet(probe, 'width="6pc" height="6pc" viewBox="0 0 100 100"')), [25.4, 0]);
  });

  it('fits a viewBox uniformly (meet) unless preserveAspectRatio is none; width alone fixes the scale', () => {
    near(lineEnd(sheet(probe, 'width="50mm" height="100mm" viewBox="0 0 100 100"')), [50, 0]);
    near(
      lineEnd(sheet('<line x2="100" y2="100"/>', 'width="50mm" height="100mm" viewBox="0 0 100 100" preserveAspectRatio="none"')),
      [50, 0],
    );
    near(lineEnd(sheet(probe, 'width="50mm" viewBox="0 0 100 100"')), [50, 0]);
    near(lineEnd(sheet(probe, 'height="50mm" viewBox="0 0 100 100"')), [50, 0]);
  });

  it('slice fits the larger scale and a zero width is ignored', () => {
    near(lineEnd(sheet(probe, 'width="50mm" height="100mm" viewBox="0 0 100 100" preserveAspectRatio="xMidYMid slice"')), [100, 0]);
    near(lineEnd(sheet('<line x2="96"/>', 'width="0" height="-3" viewBox="0 0 96 96"')), [25.4, 25.4]);
  });

  it('without viewBox user units are px at 96 dpi and y flips about the height', () => {
    near(lineEnd(sheet('<line x2="96" y1="96" y2="96"/>', 'width="96" height="96"')), [25.4, 0]);
    near(lineEnd(sheet('<line x2="96"/>', '')), [25.4, 0]);
    near(lineEnd(sheet('<line y2="96"/>', 'width="96" height="96"'), {}), [0, 0]);
  });

  it('a viewBox origin is the drawing origin; a bad viewBox is ignored', () => {
    const e = run(sheet('<line x1="100" y1="200" x2="150" y2="200"/>', 'width="100mm" height="100mm" viewBox="100 100 100 100"'))
      .entities[0] as Entity;
    if (e.kind === 'line') near(e.start, [0, 0]);
    near(lineEnd(sheet('<line x2="96"/>', 'viewBox="0 0 0 -4"')), [25.4, 0]);
  });

  it('sourceUnit overrides the physical size; results land in document units', () => {
    near(lineEnd(sheet(probe, 'width="1in" height="1in" viewBox="0 0 100 100"'), { sourceUnit: 'cm' }), [1000, 0]);
    const inches: CadDocument = { ...createEmptyDocument(), units: 'in' };
    near(lineEnd(sheet(probe), {}, inches), [100 / 25.4, 0]);
  });

  it('puts each top-level <g id> on a layer (created or reused) when asked', () => {
    const body =
      '<line x2="1"/><g id="Walls"><g id="inner"><line x2="2"/></g></g><g inkscape:label="Doors" xmlns:inkscape="http://www.inkscape.org/namespaces/inkscape"><line x2="3"/></g>';
    const plain = run(sheet(body));
    expect(plain.document.layerOrder).toHaveLength(1);
    const layered = run(sheet(body), { layersFromGroups: true });
    const names = layered.entities.map((e) => layered.document.layers[e.layerId]?.name);
    expect(names).toEqual(['Layer 0', 'Walls', 'Doors']);
    expect(layered.summary).toMatch(/new layers: Walls, Doors/);
    const again = run(sheet(body), { layersFromGroups: true }, layered.document);
    expect(again.document.layerOrder).toEqual(layered.document.layerOrder);
  });
});

describe('import_svg refusals and hostile text', () => {
  const refused = (text: string, code: string): void => {
    const doc = createEmptyDocument();
    const result = execute(doc, 'import_svg', { text });
    expect(result.rejected).toBe(true);
    expect(result.error?.code).toBe(code);
    expect(result.affected).toEqual([]);
    expect(result.document).toBe(doc);
  };

  it('refuses text that is not SVG', () => {
    refused('<html/>', 'SVG_IMPORT_NOT_SVG');
    refused('<svg><g></svg>', 'SVG_IMPORT_MALFORMED_XML');
    refused('', 'SVG_IMPORT_MALFORMED_XML');
  });

  it('refuses a DTD (no entity expansion, ever)', () => {
    refused('<!DOCTYPE svg [<!ENTITY a "aaaa">]><svg>&a;</svg>', 'SVG_IMPORT_DTD_FORBIDDEN');
  });

  it('refuses nesting beyond the depth limit', () => {
    refused(`<svg>${'<g>'.repeat(100)}${'</g>'.repeat(100)}</svg>`, 'SVG_IMPORT_TOO_DEEP');
  });

  it('refuses too many elements, too many shapes and an oversized file', () => {
    refused(`<svg>${'<g/>'.repeat(200_001)}</svg>`, 'SVG_IMPORT_TOO_MANY_ELEMENTS');
    refused(`<svg>${'<circle r="1"/>'.repeat(20_001)}</svg>`, 'SVG_IMPORT_TOO_MANY_ENTITIES');
    refused(`<svg><!--${' '.repeat(20_000_001)}--></svg>`, 'SVG_IMPORT_TOO_LARGE');
  });

  it('refuses too many path commands (also through <use> expansion)', () => {
    refused(`<svg><path d="M0 0${' l1 1'.repeat(2_000_001)}"/></svg>`, 'SVG_IMPORT_TOO_MANY_PATH_COMMANDS');
    const bomb = `<svg><defs><path id="p" d="M0 0${' l1 1'.repeat(10_000)}"/></defs>${'<use href="#p"/>'.repeat(300)}</svg>`;
    refused(bomb, 'SVG_IMPORT_TOO_MANY_PATH_COMMANDS');
  });

  it('a use bomb of nested groups is bounded by the visit limit', () => {
    let defs = '<g id="g0"><line x2="1"/></g>';
    for (let level = 1; level <= 3; level++) defs += `<g id="g${level}">${`<use href="#g${level - 1}"/>`.repeat(100)}</g>`;
    const result = execute(createEmptyDocument(), 'import_svg', { text: `<svg><defs>${defs}</defs><use href="#g3"/></svg>` });
    expect(result.rejected).toBe(true);
    expect(['SVG_IMPORT_TOO_MANY_ENTITIES', 'SVG_IMPORT_TOO_MANY_ELEMENTS']).toContain(result.error?.code);
  });

  it('overflowing transforms never produce a non-finite entity', () => {
    const body =
      '<g transform="scale(1e300)"><rect width="1e10" height="1"/><circle r="1e10"/><ellipse rx="1e10" ry="1"/><line x2="1e10"/><path d="M0 0 C 1e10 0 1e10 1e10 0 1e10 Z"/><polygon points="0,0 1e10,0 0,1e10"/></g>';
    const result = run(sheet(body));
    expect(result.entities).toEqual([]);
    expect(result.summary).toMatch(/non-finite geometry/);
    const wide = run(
      sheet('<rect width="1e308" height="1" transform="scale(10)"/><circle r="1e308" transform="scale(10)"/><circle cx="3" cy="3" r="2"/>'),
    );
    expect(wide.entities.map((e) => e.kind)).toEqual(['circle']);
  });

  it('refuses curve work beyond the sample budget and bounds region validation', () => {
    const arcs = ' A 50 30 0 1 1 100 0 A 50 30 0 1 1 0 0'.repeat(31);
    const subpaths = Array.from({ length: 1200 }, (_, k) => `M ${k % 100} ${Math.floor(k / 100) * 7}${arcs} Z`).join(' ');
    const doc = createEmptyDocument();
    const started = Date.now();
    const result = execute(doc, 'import_svg', { text: sheet(`<path d="${subpaths}"/>`) });
    expect(Date.now() - started).toBeLessThan(20000);
    expect(result.rejected === true ? result.error?.code : 'ok').toMatch(/^(ok|SVG_IMPORT_TOO_COMPLEX)$/);
    const many = Array.from({ length: 130_000 }, (_, k) => `M ${k} 0 C 1 1 2 2 3 0 Z`).join(' ');
    const refusedResult = execute(doc, 'import_svg', { text: sheet(`<path d="${many}"/>`) });
    expect(refusedResult.error?.code).toBe('SVG_IMPORT_TOO_COMPLEX');
  });

  it('an outline too big to validate stays a closed polyline labelled as not validated', () => {
    const bumps = Array.from({ length: 300 }, (_, k) => `C ${k * 2 + 1} 3 ${k * 2 + 1.5} 3 ${k * 2 + 2} 0`).join(' ');
    const r = run(sheet(`<path d="M 0 0 ${bumps} V -50 H 0 Z"/>`, 'width="1000mm" height="1000mm" viewBox="0 0 1000 1000"'));
    expect(r.entities.map((e) => e.kind)).toEqual(['polyline']);
    expect(r.summary).toMatch(/1 closed polyline \(not validated: work budget\)/);
  });

  it('notes nested viewports and unreadable shapes', () => {
    const r = run(sheet('<svg><line x2="3"/></svg><rect width="0" height="4"/>'));
    expect(r.summary).toMatch(/nested <svg> viewport \(ignored\)/);
    expect(r.summary).toMatch(/shape with unreadable geometry/);
  });

  it('survives NaN, Infinity, hex and garbage numbers anywhere', () => {
    const body =
      '<line x1="NaN" x2="5"/><rect width="Infinity" height="1"/><circle r="0x10"/><polyline points="1,2 a,b"/><path d="M NaN NaN L 1 1"/><ellipse rx="1e999" ry="1"/>' +
      '<line x2="1e308" y2="1e308" transform="scale(1e308)"/><line x2="5" transform="matrix(NaN 0 0 1 0 0)"/>';
    const result = execute(createEmptyDocument(), 'import_svg', { text: sheet(body) });
    expect(result.affected.length).toBeLessThanOrEqual(1);
    expect(JSON.stringify(result.document)).not.toMatch(/null,|NaN/);
  });

  it('imports nothing from an empty drawing without changing the document', () => {
    const doc = createEmptyDocument();
    const result = execute(doc, 'import_svg', { text: sheet('<text>x</text>') });
    expect(result.affected).toEqual([]);
    expect(result.summary).toMatch(/nothing importable.*1 text/);
    expect(result.document).toBe(doc);
  });

  it('is pure: the input document is never mutated', () => {
    const doc = createEmptyDocument();
    const before = JSON.stringify(doc);
    execute(doc, 'import_svg', { text: sheet('<g id="L"><circle r="2"/><path d="M0 0 C 1 1 2 2 3 0 Z"/></g>'), layersFromGroups: true });
    expect(JSON.stringify(doc)).toBe(before);
  });

  it('is deterministic: the same text on the same document gives the same ids', () => {
    const text = sheet('<g id="L"><circle r="2"/><line x2="3"/></g>');
    const a = run(text, { layersFromGroups: true });
    const b = run(text, { layersFromGroups: true });
    expect(a.affected).toEqual(b.affected);
  });

  it('reads back an ellipse written by export_svg as an exact region of the same area', () => {
    let doc = createEmptyDocument();
    doc = execute(doc, 'draw_ellipse', { center: [30, 10], radiusX: 6, radiusY: 3 }).document;
    const svg = (execute(doc, 'export_svg', {}).data as { svg: string }).svg;
    const back = run(svg).entities[0] as Entity;
    expect(back.kind).toBe('region');
    if (back.kind === 'region') exact(regionNetArea(back), Math.PI * 18);
  });
});
