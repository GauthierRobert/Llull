/** The operator-stub scene of the aspect envelope tests: a DN100 run (x 0 -> 6000) with a gate valve at x = 3000, stem up. */
import { createEmptyDocument, type CadDocument } from '@core/model/types';
import { apply, ok } from '../../../helpers/commandAssertions';
import { rteJson } from '../../plant/piping/rteFixtures';

type Row = Record<string, unknown>;
const withoutUndefined = (row: Row): Row => Object.fromEntries(Object.entries(row).filter(([, value]) => value !== undefined));

/** The operator stub catalogue (the first of spec CS150OP) with one gate valve row: the 650 / 400 x 30 operator, then `extra` fields (undefined removes one). */
const operatorCatalogue = (extra: Row): Row => ({
  ...rteJson('catalog_stub_operators.json'),
  families: [
    {
      id: 'asme-b16.10-gate-operators-rte-stub',
      type: 'valveGate',
      standard: 'ASME B16.10',
      dimensionalStandard: 'ASME',
      ends: ['FL'],
      sizes: [
        withoutUndefined({
          nps: 4,
          class: 150,
          facing: 'RF',
          faceToFace: 229,
          stemHeight: 650,
          handwheelDiameter: 400,
          handwheelThickness: 30,
          ...extra,
          provenance: { sourceId: 'test', citation: 'test input' },
        }),
      ],
    },
  ],
});

/** A DN100 run on CS150OP (x 0 -> 6000 at z 0) with a gate valve at x = 3000, stem up; `catalogue` extra row fields come first in the search. */
export function addValveRun(extra: Row = {}): { doc: CadDocument; runId: string } {
  let doc = apply(createEmptyDocument(), 'set_units', { units: 'mm' });
  doc = apply(doc, 'import_piping_catalog', { catalog: rteJson('catalog_stub_cs150.json') });
  doc = apply(doc, 'import_piping_catalog', { catalog: operatorCatalogue(extra) });
  doc = apply(doc, 'import_pipe_spec', { spec: rteJson('spec_cs150_operators.json') });
  doc = apply(doc, 'create_pipeline', { service: 'P', sequence: '7001', spec: 'CS150OP', dn: 100 });
  const lineId = doc.plant?.piping?.lineOrder[0] as string;
  doc = apply(doc, 'add_tie_in_point', { tag: 'A', position: [0, 0, 0], direction: [1, 0, 0], dn: 100, endType: 'BW' });
  doc = apply(doc, 'add_tie_in_point', { tag: 'B', position: [6000, 0, 0], direction: [-1, 0, 0], dn: 100, endType: 'BW' });
  const [a, b] = doc.plant?.piping?.tieInOrder as [string, string];
  const routed = ok(doc, 'route_pipe', { lineId, from: { portId: a }, to: { portId: b } });
  const runId = (routed.data as { runId: string }).runId;
  const placed = ok(routed.document, 'insert_inline_component', { runId, type: 'valveGate', at: { leg: 0, centreDistance: 3000 } });
  return { doc: placed.document, runId };
}
