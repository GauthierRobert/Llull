/** VIZ1-a: render_view `look: "presentation"` — contract, prepare stage (palette, accent, explicit appearance), ambient occlusion, refusals. */
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { defaultContext } from '@core/commands/context';
import { createEmptyDocument, type CadDocument } from '@core/model/types';
import type { RasterLook, RasterScene } from '@core/model/raster';
import { rasterScenePixels } from '@core/commands/render/raster';
import { occlusionField } from '@core/commands/render/presentationPixels';
import type { Buffers } from '@core/commands/render/rasterBuffers';
import { REFERENCE_RENDERER_VERSION } from '@core/commands/render/rendererProvenance';
import { apply } from '../../helpers/commandAssertions';
import { expectPure } from '../../helpers/expectNoOp';

interface View {
  svg: string;
  svgSha256: string;
  look?: string;
  lookVersion?: string;
  rendererVersion: string;
}

function bracket(): { doc: CadDocument; ids: string[] } {
  let doc = createEmptyDocument();
  const ids: string[] = [];
  const add = (name: string, params: Record<string, unknown>): void => {
    const result = execute(doc, name, params);
    expect(result.error, result.summary).toBeUndefined();
    doc = result.document;
    ids.push(...result.affected);
  };
  add('add_box', { size: [60, 40, 6], color: '#c05030' });
  add('add_box', { size: [6, 40, 30], position: [-27, 0, 18], color: '#3070c0' });
  add('add_cylinder', { radius: 8, height: 20, position: [10, 0, 13], color: '#40a060' });
  return { doc, ids };
}

const view = (doc: CadDocument, params: Record<string, unknown> = {}): { result: ReturnType<typeof execute>; data: View } => {
  const result = execute(doc, 'render_view', { width: 160, height: 120, ...params });
  return { result, data: result.data as View };
};

/** The scenes render_view hands to its pixel stage for `params` (captured through a raster port that draws them with the reference stage). */
function captured(doc: CadDocument, params: Record<string, unknown>): { scenes: RasterScene[]; engines: string[]; summary: string } {
  const scenes: RasterScene[] = [];
  const engines: string[] = [];
  const port = {
    render: (scene: RasterScene, engine: 'gpu' | 'cpu') => {
      scenes.push(scene);
      engines.push(engine);
      return {
        ok: true,
        image: { rgba: rasterScenePixels(scene), device: 'capture', deterministic: false, engine: 'native-cpu', version: 'test' },
      } as const;
    },
  };
  const result = execute(
    doc,
    'render_view',
    { width: 160, height: 120, renderer: 'native', ...params },
    { ...defaultContext(), raster: port },
  );
  return { scenes, engines, summary: result.summary };
}

const chroma = (r: number, g: number, b: number): number => (Math.max(r, g, b) - Math.min(r, g, b)) / Math.max(r, g, b, 1);

/** Number of faces of the scene drawn in a chromatic colour (the accent), and of those left as low-chroma neutrals. */
function faceCounts(scene: RasterScene | undefined): { chromatic: number; neutral: number; other: number } {
  const counts = { chromatic: 0, neutral: 0, other: 0 };
  for (let f = 0; f < (scene?.faces.length ?? 0) / 8; f += 1) {
    const [r = 0, g = 0, b = 0] = Array.from(scene?.faces.slice(f * 8, f * 8 + 3) ?? []);
    const c = chroma(r, g, b);
    if (c > 0.5) counts.chromatic += 1;
    else if (c < 0.25) counts.neutral += 1;
    else counts.other += 1;
  }
  return counts;
}

const sceneOf = (doc: CadDocument, params: Record<string, unknown>): RasterScene | undefined =>
  captured(doc, { look: 'presentation', ...params }).scenes[0];

describe('render_view look: presentation — contract', () => {
  it('leaves the engineering look unchanged: no look given = look "engineering", no data.look, no root attribute', () => {
    const { doc } = bracket();
    const plain = view(doc).data;
    const explicit = view(doc, { look: 'engineering' }).data;
    expect(explicit.svg).toBe(plain.svg);
    expect(explicit.svgSha256).toBe(plain.svgSha256);
    expect(plain.look).toBeUndefined();
    expect(plain.rendererVersion).toBe(REFERENCE_RENDERER_VERSION);
    expect(plain.svg).not.toContain('data-look');
    expect(plain.svg).not.toContain('llull-background');
  });

  it('draws a different, deterministic picture, tagged with its look, a gradient background and no caption by default', () => {
    const { doc } = bracket();
    const plain = view(doc).data;
    const first = view(doc, { look: 'presentation' });
    const again = view(doc, { look: 'presentation' });
    expect(first.data.svgSha256).toBe(again.data.svgSha256);
    expect(first.data.svgSha256).not.toBe(plain.svgSha256);
    expect(first.data.look).toBe('presentation');
    expect(first.data.lookVersion).toBe('presentation/1');
    expect(first.data.svg).toContain('data-look="presentation"');
    expect(first.data.svg).toContain('url(#llull-background)');
    expect(first.data.svg).not.toContain('ISO |');
    expect(first.result.summary).toContain('Presentation look (presentation/1)');
    expect(first.result.affected).toEqual([]);
    expectPure(doc, () => execute(doc, 'render_view', { look: 'presentation' }));
  });

  it('a given background replaces the gradient; grid and axes are off unless asked for', () => {
    const { doc } = bracket();
    const flat = view(doc, { look: 'presentation', background: '#ffffff' }).data.svg;
    expect(flat).not.toContain('llull-background');
    expect(flat).toContain('fill="#ffffff"');
    const withGrid = view(doc, { look: 'presentation', background: '#ffffff', showGrid: true, showAxes: true }).data.svg;
    expect(withGrid.length).toBeGreaterThan(flat.length);
  });

  it('works in perspective, with a cutaway and with review shading (the highlight set is the default accent)', () => {
    const { doc, ids } = bracket();
    expect(view(doc, { look: 'presentation', projection: 'perspective' }).data.look).toBe('presentation');
    const cut = view(doc, { look: 'presentation', cut: { planes: [{ normal: [1, 0, 0], offset: 0 }] } });
    expect(cut.result.error).toBeUndefined();
    const review = view(doc, { look: 'presentation', shading: 'review', highlightEntityIds: [ids[0] ?? ''] });
    expect(review.result.error).toBeUndefined();
    expect(review.result.summary).toContain('1 accent entity');
  });

  it('above the supersampling limit the summary says the look is drawn at output resolution', () => {
    const { doc } = bracket();
    expect(view(doc, { look: 'presentation' }).result.summary).not.toContain('not supersampled');
    expect(view(doc, { look: 'presentation', width: 1300, height: 1000 }).result.summary).toContain('not supersampled');
  });

  it('refuses vector mode and bad parameters; ignores unknown accent ids and accent parameters of the engineering look, naming them', () => {
    const { doc } = bracket();
    const vector = execute(doc, 'render_view', { look: 'presentation', mode: 'vector' });
    expect(vector.affected).toEqual([]);
    expect(vector.summary).toContain('VIS_RENDER_INVALID');
    expect(execute(doc, 'render_view', { look: 'presentation', accentColor: 'red' }).summary).toContain('invalid params');
    expect(execute(doc, 'render_view', { look: 'presentation', accentColor: '#12345' }).summary).toContain('accentColor');
    expect(execute(doc, 'render_view', { look: 'shiny' }).summary).toContain('invalid params');
    expect(execute(doc, 'render_view', { look: 'presentation', accentEntityIds: 'box-1' }).summary).toContain('invalid params');
    const unknown = view(doc, { look: 'presentation', accentEntityIds: ['ghost', 'ghost-2'] });
    expect(unknown.data.look).toBe('presentation');
    expect(unknown.result.summary).toContain('Ignored 2 unknown accent id(s): ghost, ghost-2');
    const engineering = view(doc, { accentEntityIds: ['x'], accentColor: '#ff0000' });
    expect(engineering.result.summary).toContain('apply to look "presentation" only');
    expect(engineering.data.look).toBeUndefined();
  });

  it('with the native renderer the presentation look asks for the CPU twin and says so', () => {
    const { doc } = bracket();
    const presentation = captured(doc, { look: 'presentation' });
    expect(presentation.engines).toEqual(['cpu']);
    expect(presentation.summary).toContain('presentation look is drawn by the native CPU twin');
    expect(presentation.scenes[0]?.look?.version).toBe(1);
    const engineering = captured(doc, {});
    expect(engineering.engines).toEqual(['gpu']);
    expect(engineering.scenes[0]?.look).toBeUndefined();
  });
});

describe('render_view look: presentation — palette, accent, appearance', () => {
  it('maps every colour to a light low-chroma neutral; only the named entities are chromatic accents', () => {
    const { doc, ids } = bracket();
    const none = faceCounts(sceneOf(doc, {}));
    expect(none.chromatic).toBe(0);
    expect(none.other).toBe(0);
    const total = none.neutral;
    const accented = ids.map((id) => faceCounts(sceneOf(doc, { accentEntityIds: [id] })));
    for (const counts of accented) {
      expect(counts.chromatic).toBeGreaterThan(0);
      expect(counts.other).toBe(0);
      expect(counts.chromatic + counts.neutral).toBe(total);
    }
    expect(accented.reduce((sum, counts) => sum + counts.chromatic, 0)).toBe(total);
    expect(faceCounts(sceneOf(doc, { accentEntityIds: ids })).neutral).toBe(0);
  });

  it('draws the accent colour, default #d9480f, or the given one', () => {
    const { doc, ids } = bracket();
    const first = (scene: RasterScene | undefined): number[] => {
      for (let f = 0; f < (scene?.faces.length ?? 0) / 8; f += 1) {
        const rgb = Array.from(scene?.faces.slice(f * 8, f * 8 + 3) ?? []);
        if (chroma(rgb[0] ?? 0, rgb[1] ?? 0, rgb[2] ?? 0) > 0.5) return rgb;
      }
      return [];
    };
    const [r = 0, g = 0, b = 0] = first(sceneOf(doc, { accentEntityIds: [ids[0] ?? ''] }));
    expect(r).toBeGreaterThan(g * 2);
    expect(g).toBeGreaterThan(b);
    const [r2 = 0, g2 = 0, b2 = 0] = first(sceneOf(doc, { accentEntityIds: [ids[0] ?? ''], accentColor: '#0000ff' }));
    expect(b2).toBeGreaterThan(0);
    expect(r2 + g2).toBe(0);
  });

  it('the review highlight set is the default accent', () => {
    const { doc, ids } = bracket();
    const named = faceCounts(sceneOf(doc, { accentEntityIds: [ids[1] ?? ''] }));
    const reviewed = faceCounts(sceneOf(doc, { shading: 'review', highlightEntityIds: [ids[1] ?? ''] }));
    expect(reviewed).toEqual(named);
    expect(reviewed.chromatic).toBeGreaterThan(0);
  });

  it('keeps the colour of an entity with an explicit appearance', () => {
    const base = bracket();
    let doc = apply(base.doc, 'create_material', { name: 'paint', density: 1000, densityUnit: 'kg/m^3', color: '#ff0000' });
    doc = apply(doc, 'assign_material', { materialName: 'paint', entityIds: [base.ids[1] ?? ''] });
    doc = apply(doc, 'set_material_appearance', { material: 'paint', roughness: 0.4, baseColor: '#ff0000' });
    const kept = faceCounts(sceneOf(doc, {}));
    expect(kept.chromatic).toBe(faceCounts(sceneOf(base.doc, { accentEntityIds: [base.ids[1] ?? ''] })).chromatic);
    expect(kept.other).toBe(0);
  });

  it('lights in camera space: faces differ in brightness, and a face turned toward the key is brighter than one turned away', () => {
    const { doc } = bracket();
    const scene = sceneOf(doc, {});
    const tones = Array.from(
      { length: (scene?.faces.length ?? 0) / 8 },
      (_, f) => (scene?.faces[f * 8] ?? 0) + (scene?.faces[f * 8 + 1] ?? 0),
    );
    expect(new Set(tones).size).toBeGreaterThan(1);
    expect(Math.max(...tones)).toBeGreaterThan(Math.min(...tones) * 1.1);
  });
});

/** A flat orthographic scene around hand-made buffers: `faceOf(x, y)` and `depthOf(x, y)` define every pixel. */
function field(
  size: number,
  faceOf: (x: number, y: number) => number,
  depthOf: (x: number, y: number) => number,
  depthJump = 1000,
): { scene: RasterScene; look: RasterLook; buffers: Buffers } {
  const depth = new Float32Array(size * size);
  const face = new Int32Array(size * size);
  for (let y = 0; y < size; y += 1)
    for (let x = 0; x < size; x += 1) {
      face[y * size + x] = faceOf(x, y);
      depth[y * size + x] = depthOf(x, y);
    }
  const look: RasterLook = {
    version: 1,
    aoRadius: 8,
    aoStrength: 0.6,
    pixelWorld: 1,
    focal: 0,
    outlineRgb: [43, 43, 43],
    edgeWidth: 2,
    silhouetteWidth: 3,
    shadowRgb: [0, 0, 0],
    shadowOpacity: 0,
    shadowBlur: 1,
    shadowFirstLoop: 0,
    shadowLoopCount: 0,
  };
  const scene: RasterScene = {
    width: size,
    height: size,
    samples: 1,
    projection: 'orthographic',
    depthJump,
    creaseCos: 0.9,
    faces: Float64Array.from([200, 200, 200, 0, 0, 1, 0, 0, 200, 200, 200, 0, 0, 1, 1, 0, 90, 90, 90, 0, 0, 1, -1, 2]),
    fills: new Float64Array(),
    loops: new Float64Array(),
    points: new Float64Array(),
    strokes: new Float64Array(),
    look,
  };
  return { scene, look, buffers: { width: size, height: size, depth, face } };
}

describe('ambient occlusion', () => {
  const at = (occlusion: Float32Array, size: number, x: number, y: number): number => occlusion[y * size + x] ?? 0;

  it('is zero on a flat plane, also a tilted one', () => {
    for (const [slopeX, slopeY] of [
      [0, 0],
      [0.3, -0.2],
    ] as const) {
      const { scene, look, buffers } = field(
        48,
        () => 0,
        (x, y) => 500 + slopeX * x + slopeY * y,
      );
      expect(Math.max(...occlusionField(scene, look, buffers))).toBeLessThan(1e-3);
    }
  });

  it('is in [0.2, 0.6] at the bottom of a concave right-angle corner, and fades away from it', () => {
    const size = 48;
    const { scene, look, buffers } = field(
      size,
      (x) => (x < 24 ? 0 : 1),
      (x) => 500 - Math.abs(x - 23.5),
    );
    const occlusion = occlusionField(scene, look, buffers);
    const corner = at(occlusion, size, 24, 24);
    expect(corner).toBeGreaterThanOrEqual(0.2);
    expect(corner).toBeLessThanOrEqual(0.6);
    expect(corner).toBeGreaterThan(at(occlusion, size, 24 - 7, 24));
    expect(at(occlusion, size, 4, 24)).toBeLessThan(0.02);
  });

  it('does not bleed across a depth jump: the open plane next to a much nearer valley stays unoccluded', () => {
    const size = 48;
    const { scene, look, buffers } = field(
      size,
      (x) => (x < 24 ? 0 : 1),
      (x) => (x < 24 ? 500 : 400 - Math.abs(x - 36)),
      5,
    );
    const occlusion = occlusionField(scene, look, buffers);
    for (let y = 8; y < 40; y += 1) for (let x = 0; x < 24; x += 1) expect(at(occlusion, size, x, y)).toBeLessThan(1e-6);
    expect(at(occlusion, size, 36, 24)).toBeGreaterThan(0.1);
  });

  it('empty pixels and sketch strokes carry no occlusion and occlude nothing', () => {
    const size = 32;
    const { scene, look, buffers } = field(
      size,
      (x) => (x < 16 ? -1 : x < 20 ? 2 : 0),
      (x) => (x < 16 ? Infinity : x < 20 ? 100 : 500),
    );
    const occlusion = occlusionField(scene, look, buffers);
    expect(Array.from(occlusion).every((v, i) => (i % size < 20 ? v === 0 : v < 1e-6))).toBe(true);
  });

  it('contact shadows add soft coverage around the parts and none with contactShadow false', () => {
    const { doc } = bracket();
    const covered = (params: Record<string, unknown>): number => {
      const scene = captured(doc, { look: 'presentation', width: 200, height: 150, ...params }).scenes[0] as RasterScene;
      return rasterScenePixels(scene).filter((alpha, i) => i % 4 === 3 && alpha > 0).length;
    };
    const [without, withShadow] = [covered({ contactShadow: false }), covered({})];
    expect(withShadow).toBeGreaterThan(without + 100);
    const scene = captured(doc, { look: 'presentation', contactShadow: false }).scenes[0];
    expect(scene?.look).toMatchObject({ shadowOpacity: 0, shadowLoopCount: 0 });
  });

  it('a real picture is darkened by it (strength 0 differs) and is the same on every run', () => {
    const { doc } = bracket();
    const scene = captured(doc, { look: 'presentation', width: 200, height: 150 }).scenes[0] as RasterScene;
    expect(scene.look?.aoRadius).toBeGreaterThan(0);
    const first = rasterScenePixels(scene);
    expect(rasterScenePixels(scene)).toEqual(first);
    expect(first).not.toEqual(rasterScenePixels({ ...scene, look: { ...(scene.look as RasterLook), aoStrength: 0 } }));
  });
});

describe('render_walkthrough look: presentation', () => {
  function walk(): CadDocument {
    let doc = bracket().doc;
    for (const [name, eye] of [
      ['a', [-90, -90, 40]],
      ['b', [90, -90, 40]],
    ] as const)
      doc = apply(doc, 'save_viewpoint', { name, camera: { projection: 'perspective', eye, direction: [0, 1, -0.3], fovDeg: 50 } });
    return apply(doc, 'create_walkthrough', { name: 'W', keys: ['vp-1', 'vp-2'].map((viewpointId) => ({ viewpointId, seconds: 1 })) });
  }
  const frames = (
    extra: Record<string, unknown>,
  ): { files: { base64: string }[]; frameSha256: string[]; look?: string; summary: string } => {
    const result = execute(walk(), 'render_walkthrough', { id: 'wt-3', fps: 1, width: 96, height: 64, ...extra });
    expect(result.error, result.summary).toBeUndefined();
    return { ...(result.data as { files: { base64: string }[]; frameSha256: string[]; look?: string }), summary: result.summary };
  };

  it('keeps the engineering frames byte for byte and draws the presentation look on request', () => {
    const plain = frames({});
    expect(frames({ look: 'engineering' }).frameSha256).toEqual(plain.frameSha256);
    expect(plain.look).toBeUndefined();
    const presentation = frames({ look: 'presentation' });
    expect(presentation.look).toBe('presentation');
    expect(presentation.summary).toContain('look presentation');
    expect(presentation.frameSha256).toHaveLength(plain.frameSha256.length);
    presentation.frameSha256.forEach((sha, i) => expect(sha).not.toBe(plain.frameSha256[i]));
    expect(frames({ look: 'presentation' }).frameSha256).toEqual(presentation.frameSha256);
    expect(frames({ look: 'presentation', background: '#ffffff' }).frameSha256).not.toEqual(presentation.frameSha256);
  });

  it('names unknown accent ids and refuses a bad accent colour', () => {
    expect(frames({ look: 'presentation', accentEntityIds: ['ghost'] }).summary).toContain('Ignored 1 unknown accent id(s): ghost');
    expect(frames({ accentColor: '#112233' }).summary).toContain('apply to look "presentation" only');
    const bad = execute(walk(), 'render_walkthrough', { id: 'wt-3', look: 'presentation', accentColor: 'nope' });
    expect(bad.summary).toContain('invalid params');
  });
});
