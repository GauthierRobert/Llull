/**
 * The plant-scale synthetic document of the S3P-PRJ-09 gate: `objects` building elements laid on a regular grid: steel members, legacy pipes in lines and equipment boxes,
 * plus 200 drawing volumes with their volume drawings. Built by writing elements directly (the commands cost O(n) each); every object is real model data the
 * command layer reads (the same shape `add_steel_member` / `add_pipe_run` / `add_equipment` store).
 */
import { deserializeDocument, serializeDocument } from '@core/commands/persistence/serialization';
import { createEmptyDocument, type CadDocument } from '@core/model/types';
import { getBuilding } from '@aec/building/model';
import type { BuildingElement } from '@aec/building/types';
import { apply } from '../../../tests/helpers/commandAssertions';
import { rteJson } from '../../../tests/unit/plant/piping/rteFixtures';

export const SCALE_VOLUMES = 200;

/** Spacing of the grid cells, mm: members 3 m long, pipes 400 mm, equipment 1 m, all clear of each other. */
const CELL_X = 6000;
const CELL_Y = 4000;
const COLUMNS = 400;

/** Routed runs (DN100 with a flanged gate valve with an operator: 2 + 4 flanged joints, a valve envelope pair) cloned over the empty strip south of the grid: the maintenance / operational envelope path of the interference run. */
export const SCALE_ROUTED_RUNS = 100;

type Json = Record<string, unknown>;
const OFFSET_KEYS = new Set(['point', 'position', 'surface']);

/** `value` moved by `offset`, with every id of `ids` renamed by `rename` (positions only: directions, lengths and distances are relative). */
function moved(value: unknown, offset: [number, number, number], key = ''): unknown {
  if (Array.isArray(value)) {
    if (value.length === 3 && value.every((entry) => typeof entry === 'number') && (OFFSET_KEYS.has(key) || key === 'pis'))
      return value.map((entry, axis) => (entry as number) + (offset[axis] as number));
    return value.map((entry) => moved(entry, offset, key === 'pis' ? key : ''));
  }
  if (typeof value === 'object' && value !== null)
    return Object.fromEntries(Object.entries(value as Json).map(([name, entry]) => [name, moved(entry, offset, name)]));
  return value;
}

/** The scene of the envelope tests (one run with a gate valve on its +X leg) saved once, then written `count` times with step-scoped ids and positions in the strip y < -20 m. */
function withRoutedRuns(doc: CadDocument, count: number): CadDocument {
  let scene = apply(createEmptyDocument(), 'set_units', { units: 'mm' });
  scene = apply(scene, 'import_piping_catalog', { catalog: rteJson('catalog_stub_cs150.json') });
  scene = apply(scene, 'import_piping_catalog', { catalog: rteJson('catalog_stub_operators.json') });
  scene = apply(scene, 'import_pipe_spec', { spec: rteJson('spec_cs150_operators.json') });
  scene = apply(scene, 'create_pipeline', { service: 'P', sequence: '7001', spec: 'CS150OP', dn: 100 });
  scene = apply(scene, 'add_tie_in_point', { tag: 'A', position: [0, 0, 0], direction: [1, 0, 0], dn: 100, endType: 'BW' });
  scene = apply(scene, 'add_tie_in_point', { tag: 'B', position: [6000, 0, 0], direction: [-1, 0, 0], dn: 100, endType: 'BW' });
  const piping = scene.plant?.piping;
  const [a, b] = piping?.tieInOrder as [string, string];
  scene = apply(scene, 'route_pipe', { lineId: piping?.lineOrder[0], from: { portId: a }, to: { portId: b } });
  const runId = scene.plant?.piping?.runOrder[0] as string;
  scene = apply(scene, 'insert_inline_component', { runId, type: 'valveGate', at: { leg: 0, centreDistance: 3000 } });
  const one = scene.plant?.piping as unknown as {
    lines: Json;
    runs: Json;
    tieIns: Json;
    lineOrder: string[];
    runOrder: string[];
    tieInOrder: string[];
  };
  const ids = [...Object.keys(one.lines), ...Object.keys(one.runs), ...Object.keys(one.tieIns)];
  const lines: Json = {};
  const runs: Json = {};
  const tieIns: Json = {};
  const orders = { lineOrder: [] as string[], runOrder: [] as string[], tieInOrder: [] as string[] };
  for (let k = 0; k < count; k += 1) {
    const rename = (text: string): string => ids.reduce((out, id) => out.replaceAll(id, `${id}~${k}`), text);
    const copy = (part: Json, into: Json): void => {
      const text = rename(JSON.stringify(moved(part, [(k % 100) * 8000, -20000 - Math.floor(k / 100) * 4000, 0])));
      Object.assign(into, JSON.parse(text) as Json);
    };
    copy(one.lines, lines);
    copy(one.runs, runs);
    copy(one.tieIns, tieIns);
    for (const key of ['lineOrder', 'runOrder', 'tieInOrder'] as const) orders[key].push(...one[key].map((id) => `${id}~${k}`));
  }
  const plant = { ...scene.plant, piping: { ...scene.plant?.piping, lines, runs, tieIns, ...orders, entityIds: {} } };
  return { ...doc, plant } as unknown as CadDocument;
}

export function scalePlant(objects: number): CadDocument {
  let doc = apply(createEmptyDocument(), 'set_units', { units: 'mm' });
  doc = apply(doc, 'add_level', { name: 'Grade', elevation: 0, height: 6000 });
  const building = getBuilding(doc);
  const levelId = building.levelOrder[0] as string;
  const elements: Record<string, BuildingElement> = { ...building.elements };
  const order = [...building.elementOrder];
  const add = (element: BuildingElement): void => {
    elements[element.id] = element;
    order.push(element.id);
  };
  const members = Math.floor(objects * 0.5);
  const equipment = Math.floor(objects * 0.05);
  const pipes = objects - members - equipment;
  const lines = Math.max(1, Math.floor(pipes / 8));
  const cell = (index: number): { x: number; y: number } => ({ x: (index % COLUMNS) * CELL_X, y: Math.floor(index / COLUMNS) * CELL_Y });
  for (let index = 0; index < members; index += 1) {
    const { x, y } = cell(index);
    add({
      id: `member-${index}`,
      mark: `M${index}`,
      entityIds: [],
      category: 'member',
      levelId,
      role: index % 2 === 0 ? 'beam' : 'column',
      profile: 'IPE300',
      start: [x, y, 3000],
      end: [x + 3000, y, 3000],
      roll: 0,
      material: 'steel',
    } as BuildingElement);
  }
  for (let index = 0; index < pipes; index += 1) {
    const { x, y } = cell(index);
    add({
      id: `pipe-${index}`,
      mark: `P${index}`,
      entityIds: [],
      category: 'pipe',
      levelId,
      points: [
        [x, y + 1000, 1000],
        [x + 400, y + 1000, 1000],
        [x + 400, y + 1400, 1000],
      ],
      diameter: 114.3,
      service: 'water',
      material: 'steel',
      line: `L-${index % lines}`,
      dn: 100,
    } as BuildingElement);
  }
  for (let index = 0; index < equipment; index += 1) {
    const { x, y } = cell(index * 3);
    add({
      id: `equipment-${index}`,
      mark: `E-${index}`,
      entityIds: [],
      category: 'equipment',
      levelId,
      name: `Equipment ${index}`,
      location: [x + 1500, y + 2500],
      angle: 0,
      size: [1000, 800, 1200],
      clearance: 300,
      weight: 500,
    } as BuildingElement);
  }
  const cableCount = Math.min(equipment, 2500);
  const cables = Object.fromEntries(
    Array.from({ length: cableCount }, (_, index) => [
      `cable-${index}`,
      {
        id: `cable-${index}`,
        tag: `C-${index}`,
        odMm: 20,
        bendFactor: 8,
        segregation: 'lv_power',
        from: { equipment: `E-${index}` },
        to: { equipment: `E-${(index + 1) % equipment}` },
      },
    ]),
  );
  // two instruments per cable, one on each end: the load and the check read every instrument-on-cable-end tie
  const instruments = Object.fromEntries(
    Array.from({ length: cableCount * 2 }, (_, index) => {
      const cable = index >> 1;
      const side = index % 2 === 0 ? 'from' : 'to';
      return [
        `instrument-${index}`,
        {
          id: `instrument-${index}`,
          tag: `PT-${index}`,
          equipmentId: `equipment-${side === 'from' ? cable : (cable + 1) % equipment}`,
          cableId: `cable-${cable}`,
          side,
        },
      ];
    }),
  );
  const electrical = {
    version: 1,
    specs: {},
    specOrder: [],
    runs: {},
    runOrder: [],
    cables,
    cableOrder: Object.keys(cables),
    paths: {},
    converted: {},
    instruments,
    instrumentOrder: Object.keys(instruments),
  };
  const plant = withRoutedRuns(doc, SCALE_ROUTED_RUNS);
  return { ...plant, systems: { ...doc.systems, electrical }, building: { ...building, elements, elementOrder: order } } as CadDocument;
}

/**
 * `scalePlant` plus 200 drawing volumes over its first rows and their volume drawings. The plant is saved and loaded once first: loading derives the display bodies of
 * every element, so the drawings are made on (and recorded against) the document as a user has it after opening it.
 */
export function scalePlantWithDrawings(objects: number): CadDocument {
  let doc = apply(deserializeDocument(serializeDocument(scalePlant(objects))), 'define_view_style', {
    id: 'equip',
    rules: [
      {
        filter: { kinds: ['equipment'] },
        graphic: { outline: true },
        label: ['{tag}', '{name}'],
        dimension: { to: 'grid', elevations: true },
      },
    ],
  });
  for (let index = 0; index < SCALE_VOLUMES; index += 1)
    doc = apply(doc, 'define_space', {
      name: `VOL-${index}`,
      kind: 'drawing_volume',
      box: { min: [index * 100, -1000, 0], max: [index * 100 + 5000, 3000, 6000] },
    });
  return apply(doc, 'create_volume_drawings', {
    volume: Array.from({ length: SCALE_VOLUMES }, (_, index) => `VOL-${index}`),
    viewStyle: 'equip',
    paper: 'A3',
  });
}
