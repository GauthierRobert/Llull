import { describe, it, expect } from 'vitest';
import { createEmptyDocument, type CadDocument } from '@core/model/types';
import { execute } from '@core/commands/registry';
import { serializeDocument, deserializeDocument } from '@core/commands/persistence/serialization';

type Raw = Record<string, unknown>;

function built(): CadDocument {
  let doc = createEmptyDocument();
  doc = execute(doc, 'add_box', { size: [1, 1, 1] }).document;
  doc = execute(doc, 'add_box', { size: [2, 2, 2] }).document;
  return doc;
}

/** Serialize `doc`, let `edit` mutate the raw document record, return the JSON string. */
function tampered(edit: (raw: Raw) => void, doc: CadDocument = built()): string {
  const envelope = JSON.parse(serializeDocument(doc)) as { document: Raw };
  edit(envelope.document);
  return JSON.stringify(envelope);
}

function expectRejected(json: string, fragment: string): void {
  const doc = createEmptyDocument();
  const result = execute(doc, 'load_document', { json });
  expect(result.document).toBe(doc);
  expect(result.affected).toEqual([]);
  expect(result.summary).toContain(fragment);
  expect(() => deserializeDocument(json)).toThrow(fragment);
}

const entityOf = (raw: Raw, index = 0): Raw => {
  const entities = raw['entities'] as Record<string, Raw>;
  return entities[Object.keys(entities)[index] as string] as Raw;
};

const BASE = { position: [0, 0, 0], rotation: [0, 0, 0], layerId: 'layer-default', color: '#112233' };
const withEntity = (id: string, body: Raw): ((raw: Raw) => void) => {
  return (raw) => {
    (raw['entities'] as Raw)[id] = { id, ...BASE, ...body };
    (raw['order'] as string[]).push(id);
  };
};
const BIG = [
  [0, 0],
  [10, 0],
  [10, 10],
];
const SMALL = [
  [4, 2],
  [8, 2],
  [8, 6],
];
const SQUARE = [
  [0, 0],
  [1, 0],
  [1, 1],
];

describe('load_document: per-kind entity checks', () => {
  const cases: ReadonlyArray<[string, Raw, string]> = [
    ['revolution segments too large', { kind: 'revolution', profile: SQUARE, axis: [0, 1, 0], angle: 6, segments: 2_000_000 }, 'segments'],
    ['revolution segments below 3', { kind: 'revolution', profile: SQUARE, axis: [0, 1, 0], angle: 6, segments: 2 }, 'segments'],
    ['revolution zero axis', { kind: 'revolution', profile: SQUARE, axis: [0, 0, 0], angle: 6, segments: 8 }, 'axis'],
    ['revolution angle 0', { kind: 'revolution', profile: SQUARE, axis: [0, 1, 0], angle: 0, segments: 8 }, 'angle'],
    ['revolution angle > 2pi', { kind: 'revolution', profile: SQUARE, axis: [0, 1, 0], angle: 7, segments: 8 }, 'angle'],
    ['revolution short profile', { kind: 'revolution', profile: [[0, 0]], axis: [0, 1, 0], angle: 6, segments: 8 }, 'profile'],
    ['extrusion bad profile', { kind: 'extrusion', profile: [[0, 0], 'x', [1, 1]], depth: 1 }, 'profile'],
    ['extrusion missing profile', { kind: 'extrusion', depth: 1 }, 'profile'],
    ['polyline bad points', { kind: 'polyline', points: [[0, 0], [1]], closed: false }, 'points'],
    ['spline missing points', { kind: 'spline', closed: false }, 'points'],
    ['polyline closed not boolean', { kind: 'polyline', points: SQUARE, closed: 'yes' }, 'closed'],
    ['line bad end', { kind: 'line', start: [0, 0], end: 'x' }, 'end'],
    ['arc non-finite angle', { kind: 'arc', center: [0, 0], radius: 1, startAngle: 'a', endAngle: 1 }, 'startAngle'],
    ['circle bad center', { kind: 'circle', center: [0], radius: 1 }, 'center'],
    ['ellipse bad center', { kind: 'ellipse', center: 5, radiusX: 1, radiusY: 1 }, 'center'],
    ['region missing loops', { kind: 'region' }, 'loops'],
    ['region no loop', { kind: 'region', loops: [] }, 'loops'],
    [
      'region loop of 2 points',
      {
        kind: 'region',
        loops: [
          [
            [0, 0],
            [1, 1],
          ],
        ],
      },
      'loop',
    ],
    [
      'region non-finite point',
      {
        kind: 'region',
        loops: [
          [
            [0, 0],
            [1, 0],
            [1, 'x'],
          ],
        ],
      },
      'loop',
    ],
    ['region too many loops', { kind: 'region', loops: Array.from({ length: 300 }, () => SQUARE) }, 'loops'],
    ['region too many points', { kind: 'region', loops: [Array.from({ length: 5000 }, (_, k) => [k, (k * k) % 7])] }, 'points in total'],
    ['region curves of another length', { kind: 'region', loops: [SQUARE], curves: [] }, 'curves'],
    [
      'region open curve chain',
      {
        kind: 'region',
        loops: [SQUARE],
        curves: [
          [
            {
              type: 'line',
              points: [
                [0, 0],
                [1, 0],
              ],
            },
          ],
        ],
      },
      'curves',
    ],
    ['region coincident loops', { kind: 'region', loops: [BIG, BIG] }, 'REGION_LOOPS_TOUCH'],
    [
      'region loops sharing a vertex',
      {
        kind: 'region',
        loops: [
          BIG,
          [
            [10, 10],
            [12, 10],
            [12, 12],
          ],
        ],
      },
      'REGION_LOOPS_TOUCH',
    ],
    [
      'region crossing loops',
      {
        kind: 'region',
        loops: [
          BIG,
          [
            [5, -2],
            [15, -2],
            [15, 4],
          ],
        ],
      },
      'REGION_LOOPS_CROSS',
    ],
    [
      'region spike loop',
      {
        kind: 'region',
        loops: [
          [
            [0, 0],
            [10, 0],
            [5, 0],
            [5, 5],
          ],
        ],
      },
      'REGION_SELF_INTERSECTING',
    ],
    [
      'region zero-area loop',
      {
        kind: 'region',
        loops: [
          [
            [1, 1],
            [1, 1],
            [1, 1],
          ],
        ],
      },
      'REGION_DEGENERATE_LOOP',
    ],
    [
      'region curves that are not the loop',
      {
        kind: 'region',
        loops: [BIG],
        curves: [
          [
            {
              type: 'line',
              points: [
                [0, 0],
                [20, 0],
              ],
            },
            {
              type: 'line',
              points: [
                [20, 0],
                [20, 20],
              ],
            },
            {
              type: 'line',
              points: [
                [20, 20],
                [0, 0],
              ],
            },
          ],
        ],
      },
      'does not match loops.0',
    ],
    ['region unknown pattern', { kind: 'region', loops: [SQUARE], hatch: { pattern: 'dots', angle: 0, spacing: 1 } }, 'hatch.pattern'],
    ['region hatch spacing 0', { kind: 'region', loops: [SQUARE], hatch: { pattern: 'lines', angle: 0, spacing: 0 } }, 'hatch.spacing'],
    [
      'region hatch origin not a point',
      { kind: 'region', loops: [SQUARE], hatch: { pattern: 'ANSI32', angle: 0, spacing: 1, origin: [1] } },
      'hatch.origin',
    ],
    [
      'region hatch origin not finite',
      { kind: 'region', loops: [SQUARE], hatch: { pattern: 'lines', angle: 0, spacing: 1, origin: [1, 'x'] } },
      'hatch.origin',
    ],
    [
      'region hatch origin a string',
      { kind: 'region', loops: [SQUARE], hatch: { pattern: 'lines', angle: 0, spacing: 1, origin: 'ab' } },
      'hatch.origin',
    ],
    ['region unknown ANSI name', { kind: 'region', loops: [SQUARE], hatch: { pattern: 'ANSI36', angle: 0, spacing: 1 } }, 'hatch.pattern'],
    ['region hatch not an object', { kind: 'region', loops: [SQUARE], hatch: 'lines' }, 'hatch.pattern'],
    ['text numeric content', { kind: 'text', content: 5, height: 1 }, 'content'],
    ['text empty content', { kind: 'text', content: '', height: 1 }, 'content'],
    ['text bad anchor', { kind: 'text', content: 'a', height: 1, anchor: 'top' }, 'anchor'],
    ['dimension bad kind', { kind: 'dimension', dimensionKind: 'x', entityIds: [] }, 'dimensionKind'],
    ['dimension bad entityIds', { kind: 'dimension', dimensionKind: 'linear', entityIds: [1] }, 'entityIds'],
    ['dimension refs not an array', { kind: 'dimension', dimensionKind: 'radial', entityIds: ['a'], refs: 'x' }, 'refs'],
    ['dimension refs wrong length', { kind: 'dimension', dimensionKind: 'radial', entityIds: ['a'], refs: [] }, 'refs'],
    ['dimension ref not an object', { kind: 'dimension', dimensionKind: 'radial', entityIds: ['a'], refs: [3] }, 'refs[0]'],
    [
      'dimension ref id mismatch',
      { kind: 'dimension', dimensionKind: 'radial', entityIds: ['a'], refs: [{ entityId: 'b', feature: 'edge' }] },
      'entityIds[0]',
    ],
    [
      'dimension ref bad feature',
      { kind: 'dimension', dimensionKind: 'radial', entityIds: ['a'], refs: [{ entityId: 'a', feature: 'x' }] },
      'feature',
    ],
    [
      'dimension ref fractional index',
      { kind: 'dimension', dimensionKind: 'radial', entityIds: ['a'], refs: [{ entityId: 'a', feature: 'vertex', index: 1.5 }] },
      'index',
    ],
    [
      'dimension ref huge index',
      { kind: 'dimension', dimensionKind: 'radial', entityIds: ['a'], refs: [{ entityId: 'a', feature: 'vertex', index: 1e12 }] },
      'index',
    ],
    ['dimension anchors not an array', { kind: 'dimension', dimensionKind: 'radial', entityIds: ['a'], anchors: {} }, 'anchors'],
    ['dimension too many anchors', { kind: 'dimension', dimensionKind: 'radial', entityIds: ['a'], anchors: [1, 2, 3, 4] }, 'anchors'],
    [
      'dimension anchor bad shape',
      { kind: 'dimension', dimensionKind: 'radial', entityIds: ['a'], anchors: [{ shape: 'blob' }] },
      'anchors[0].shape',
    ],
    [
      'dimension anchor missing point',
      { kind: 'dimension', dimensionKind: 'radial', entityIds: ['a'], anchors: [{ shape: 'point', at: [1, 2] }] },
      'anchors[0]',
    ],
    [
      'dimension anchor null coordinate',
      { kind: 'dimension', dimensionKind: 'radial', entityIds: ['a'], anchors: [{ shape: 'segment', from: [0, 0, 0], to: [null, 0, 0] }] },
      'anchors[0]',
    ],
    [
      'dimension anchor zero radius',
      { kind: 'dimension', dimensionKind: 'radial', entityIds: ['a'], anchors: [{ shape: 'circle', center: [0, 0, 0], radius: 0 }] },
      'anchors[0]',
    ],
    [
      'dimension anchors fewer than its references',
      { kind: 'dimension', dimensionKind: 'aligned', entityIds: ['a', 'b'], anchors: [{ shape: 'point', at: [0, 0, 0] }] },
      'one shape per reference',
    ],
    [
      'dimension free with a wrong anchor count',
      { kind: 'dimension', dimensionKind: 'angular', entityIds: [], anchors: [{ shape: 'point', at: [0, 0, 0] }] },
      'one shape per reference',
    ],
    [
      'dimension circle anchor on a linear dimension',
      {
        kind: 'dimension',
        dimensionKind: 'linear',
        entityIds: ['a', 'b'],
        anchors: [
          { shape: 'circle', center: [0, 0, 0], radius: 1 },
          { shape: 'point', at: [0, 0, 0] },
        ],
      },
      'point or segment',
    ],
    [
      'dimension point anchor on a radial dimension',
      { kind: 'dimension', dimensionKind: 'radial', entityIds: ['a'], anchors: [{ shape: 'point', at: [0, 0, 0] }] },
      'circle',
    ],
    ['dimension empty anchors and ids', { kind: 'dimension', dimensionKind: 'radial', entityIds: [], anchors: [] }, 'anchors'],
    ['mesh bad positions', { kind: 'mesh', mesh: { positions: ['a'], indices: [] } }, 'mesh'],
    ['mesh index out of range', { kind: 'mesh', mesh: { positions: [0, 0, 0, 1, 0, 0, 0, 1, 0], indices: [0, 1, 9] } }, 'mesh'],
    ['mesh missing', { kind: 'mesh' }, 'mesh'],
    ['bad name type', { kind: 'point', name: 3 }, 'name'],
    ['bad tags type', { kind: 'point', tags: 'x' }, 'tags'],
  ];
  it.each(cases)('rejects %s', (_label, body, fragment) => {
    expectRejected(tampered(withEntity('hostile', body)), fragment);
  });

  it('loads valid instances of the newly checked kinds', () => {
    const json = tampered((raw) => {
      withEntity('rev', { kind: 'revolution', profile: SQUARE, axis: [0, 1, 0], angle: Math.PI * 2, segments: 24 })(raw);
      withEntity('txt', { kind: 'text', content: 'hi', height: 2, anchor: 'center' })(raw);
      withEntity('pl', { kind: 'polyline', points: SQUARE, closed: true })(raw);
      withEntity('pt', { kind: 'point' })(raw);
      withEntity('big', { kind: 'region', loops: [Array.from({ length: 1500 }, (_, k) => [Math.cos(k / 238), Math.sin(k / 238)])] })(raw);
      withEntity('rg', { kind: 'region', loops: [BIG, SMALL], hatch: { pattern: 'cross', angle: 0.5, spacing: 2 } })(raw);
      withEntity('ansi', { kind: 'region', loops: [BIG, SMALL], hatch: { pattern: 'ANSI33', angle: 0, spacing: 2, origin: [0.5, 1] } })(
        raw,
      );
      withEntity('ms', { kind: 'mesh', mesh: { positions: [0, 0, 0, 1, 0, 0, 0, 1, 0], indices: [0, 1, 2] } })(raw);
      withEntity('dm', { kind: 'dimension', dimensionKind: 'radial', entityIds: ['rev'] })(raw);
      withEntity('da', {
        kind: 'dimension',
        dimensionKind: 'radial',
        entityIds: ['rev'],
        refs: [{ entityId: 'rev', feature: 'edge' }],
        anchors: [{ shape: 'circle', center: [0, 0, 0], radius: 2 }],
      })(raw);
      withEntity('dl', { kind: 'dimension', dimensionKind: 'radial', entityIds: [] })(raw);
      withEntity('df', {
        kind: 'dimension',
        dimensionKind: 'aligned',
        entityIds: [],
        anchors: [
          { shape: 'point', at: [0, 0, 0] },
          { shape: 'segment', from: [0, 0, 0], to: [1, 1, 0] },
        ],
      })(raw);
    });
    expect(Object.keys(deserializeDocument(json).entities)).toEqual(expect.arrayContaining(['rev', 'rg', 'ansi', 'da', 'df', 'dl']));
  });
});

describe('load_document: order integrity and corruption', () => {
  it('repairs an order that omits entities, so none is hidden from order-driven scans', () => {
    const doc = built();
    const json = tampered((raw) => {
      (raw['order'] as string[]).pop();
    }, doc);
    expect(deserializeDocument(json).order).toEqual(doc.order);
    expect(deserializeDocument(tampered((raw) => void (raw['order'] = []), doc)).order).toEqual(doc.order);
  });
  it('runs the corruption check in deserializeDocument for every entity (hidden by order: [])', () => {
    const json = tampered((raw) => {
      raw['order'] = [];
      entityOf(raw)['position'] = [0, 0];
    });
    expect(() => deserializeDocument(json)).toThrow();
  });
  it('rejects null smuggled into an entity vector', () => {
    expectRejected(
      tampered((raw) => {
        entityOf(raw)['size'] = [1, null, 1];
      }),
      'size',
    );
  });
});

describe('load_document: step counter', () => {
  it('rejects an unsafe nextStepNumber', () => {
    expectRejected(
      tampered((raw) => {
        raw['nextStepNumber'] = 2 ** 53 + 2;
      }),
      'nextStepNumber',
    );
  });
  it.each([0, -3, 1.5, '4'])('rejects nextStepNumber %s', (value) => {
    expectRejected(
      tampered((raw) => {
        raw['nextStepNumber'] = value;
      }),
      'nextStepNumber',
    );
  });
  it('rejects an entity id carrying an unsafe step number', () => {
    expectRejected(tampered(withEntity('box-99999999999999999999.1', { kind: 'point' })), 'step number');
  });
  it('execute mints distinct ids even if the counter is unsafe', () => {
    const base = { ...createEmptyDocument(), nextStepNumber: 2 ** 53 + 2 };
    const first = execute(base, 'add_box', { size: [1, 1, 1] });
    expect(first.document).toBe(base);
  });
});

describe('load_document: feature history', () => {
  const step = (id: string, name = 'add_box', extra: Raw = {}): Raw => ({ id, name, params: { size: [1, 1, 1] }, affected: [], ...extra });
  const withHistory = (history: unknown[]): string =>
    tampered((raw) => {
      raw['featureHistory'] = history;
    }, createEmptyDocument());
  it('rejects duplicate step ids', () => expectRejected(withHistory([step('step-1'), step('step-1')]), 'duplicate'));
  it('rejects unknown commands', () => expectRejected(withHistory([step('step-1', 'no_such_command')]), 'unknown command'));
  it.each(['replay_history', 'delete_step', 'load_document'])('rejects history-control command %s', (name) =>
    expectRejected(withHistory([step('step-1', name)]), 'edits the history itself'),
  );
  it('still reads legacy recorded meta/read-only steps', () => {
    expect(
      deserializeDocument(withHistory([step('step-1', 'set_camera'), step('step-2', 'measure_distance')])).featureHistory,
    ).toHaveLength(2);
  });
  it('rejects non-object params', () => expectRejected(withHistory([step('step-1', 'add_box', { params: 5 })]), 'params'));
  it('rejects non-string affected', () => expectRejected(withHistory([step('step-1', 'add_box', { affected: [1] })]), 'affected'));
  it('rejects non-boolean suppressed', () => expectRejected(withHistory([step('step-1', 'add_box', { suppressed: 'no' })]), 'suppressed'));
  it('accepts a well-formed step', () => {
    expect(deserializeDocument(withHistory([step('step-1', 'add_box', { suppressed: false })])).featureHistory).toHaveLength(1);
  });
});

describe('load_document: groups, animations, configurations, components', () => {
  const emptyEdit = (key: string, value: unknown): string =>
    tampered((raw) => {
      raw[key] = value;
    }, createEmptyDocument());
  it('rejects a group without memberIds array', () => expectRejected(emptyEdit('groups', { g: { id: 'g', name: 'g' } }), 'group'));
  it('rejects a group with non-string members', () =>
    expectRejected(emptyEdit('groups', { g: { id: 'g', name: 'g', memberIds: [1] } }), 'memberIds'));
  it('rejects a malformed animation', () => expectRejected(emptyEdit('animations', { a: { id: 'a', axis: 'x' } }), 'animation'));
  it('rejects a malformed configuration', () =>
    expectRejected(emptyEdit('configurations', { c: { name: 'c', parameterValues: 5 } }), 'configuration'));
  it('rejects a component without entities', () => expectRejected(emptyEdit('components', { c: { id: 'c', name: 'c' } }), 'component'));
  it('rejects a component entity that is not an object (cycle search cannot throw)', () =>
    expectRejected(emptyEdit('components', { c: { id: 'c', name: 'c', entities: { x: 5 }, order: ['x'] } }), 'component'));
  it('accepts well-formed ones', () => {
    const json = emptyEdit('groups', { g: { id: 'g', name: 'g', memberIds: [] } });
    expect(deserializeDocument(json).groups['g']).toBeDefined();
  });
});

describe('load_document: prototype keys and layerOrder', () => {
  it.each(['__proto__', 'constructor', 'toString'])('rejects entity key %s', (key) => {
    const json = tampered((raw) => {
      const entities = raw['entities'] as Raw;
      Object.defineProperty(entities, key, {
        value: { id: key, kind: 'point', ...BASE },
        enumerable: true,
        configurable: true,
        writable: true,
      });
    });
    expect(json).toContain(`"${key}":{`);
    expectRejected(json, key);
  });
  it('rejects a layers key that is a prototype key', () => {
    const json = tampered((raw) => {
      (raw['layers'] as Raw)['constructor'] = { id: 'constructor', name: 'x', visible: true, locked: false };
    });
    expectRejected(json, 'constructor');
  });
  it('rejects a layerOrder id that is not a layer', () => {
    expectRejected(
      tampered((raw) => {
        (raw['layerOrder'] as string[]).push('ghost');
      }),
      'layerOrder',
    );
  });
  it('repairs a layer missing from layerOrder by appending it', () => {
    const json = tampered((raw) => {
      (raw['layers'] as Raw)['extra'] = { id: 'extra', name: 'x', visible: true, locked: false };
    });
    expect(deserializeDocument(json).layerOrder).toContain('extra');
  });
  it('repairs duplicate layerOrder entries', () => {
    const json = tampered((raw) => {
      raw['layerOrder'] = [...(raw['layerOrder'] as string[]), ...(raw['layerOrder'] as string[])];
    });
    expect(deserializeDocument(json).layerOrder).toHaveLength(1);
  });
});

describe('load_document: document uid (VIS-ID)', () => {
  it.each([[{ a: 1 }], [7], [''], ['zz'], ['A'.repeat(32)], ['a'.repeat(31)], ['a'.repeat(33)], [null]])('refuses uid %j', (uid) => {
    expectRejected(
      tampered((raw) => {
        raw['uid'] = uid;
      }),
      'uid must be a 32-hex string',
    );
  });

  it('keeps a valid uid through save and load, and loads a document without one', () => {
    const doc = built();
    expect(doc.uid).toMatch(/^[0-9a-f]{32}$/);
    expect(deserializeDocument(serializeDocument(doc)).uid).toBe(doc.uid);
    expect(deserializeDocument(tampered((raw) => void delete raw['uid'])).uid).toBeUndefined();
  });
});

describe('load_document: layer line styles, filters and view overrides (EN11)', () => {
  const layer = (raw: Raw): Raw => (raw['layers'] as Record<string, Raw>)['layer-default'] as Raw;
  it.each<[string, (raw: Raw) => void, string]>([
    ['layer linetype', (raw) => (layer(raw)['linetype'] = 'zigzag'), 'linetype must be'],
    ['layer lineweight', (raw) => (layer(raw)['lineweight'] = 0.4), 'lineweight must be one of'],
    ['layer lineweight string', (raw) => (layer(raw)['lineweight'] = '0.5'), 'lineweight must be one of'],
    ['layer linetypeScale', (raw) => (layer(raw)['linetypeScale'] = Infinity), 'linetypeScale must be'],
    ['layer plot', (raw) => (layer(raw)['plot'] = 1), 'plot must be a boolean'],
    ['entity linetype', (raw) => (entityOf(raw)['linetype'] = {}), 'linetype must be'],
    ['entity lineweight', (raw) => (entityOf(raw)['lineweight'] = -1), 'lineweight must be one of'],
    ['filters array', (raw) => (raw['layerFilters'] = []), 'layerFilters must be an object'],
    ['filter id mismatch', (raw) => (raw['layerFilters'] = { a: { id: 'b', name: 'n', kind: 'group', layerIds: [] } }), 'matching its key'],
    [
      'filter group of unknown layer',
      (raw) => (raw['layerFilters'] = { a: { id: 'a', name: 'n', kind: 'group', layerIds: ['x'] } }),
      "layerId 'x'",
    ],
    [
      'filter __proto__ key',
      (raw) => (raw['layerFilters'] = JSON.parse('{"__proto__":{"id":"__proto__","name":"n","kind":"group","layerIds":[]}}')),
      'reserved JavaScript',
    ],
  ])('refuses %s', (_label, edit, fragment) => {
    expectRejected(tampered(edit), fragment);
  });
});
