/**
 * export_dxf checked by an independent reader: ezdxf (python3) opens the file, audits it, and reads back the DIMENSION entities, their block
 * references, DIMSTYLEs and HATCH edge paths. Skipped when python3 / ezdxf are not installed (set EZDXF_PATH to a directory holding ezdxf).
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { type CadDocument, type RegionEntity, createEmptyDocument } from '@core/model/types';
import { execute } from '@core/commands/registry';
import { polygonArea } from '@lib/polygon';
import { requireTool } from '../../requireTool';
import { referenceDoc, withDimension } from '../../helpers/dimensionDraft';
import {
  bezierCircle,
  concaveEllipsePlate,
  concavePlate,
  ellipseChain,
  regionOf,
  roundedPlate,
  wavySlab,
} from '../../helpers/regionChains';

const SCRIPT = `
import sys, os, json
if os.environ.get('EZDXF_PATH'): sys.path.insert(0, os.environ['EZDXF_PATH'])
import ezdxf
from ezdxf import path as zpath
doc = ezdxf.readfile(sys.argv[1])
audit = doc.audit()
msp = doc.modelspace()
def area(points):
    return 0.5 * sum(a.x * b.y - b.x * a.y for a, b in zip(points, points[1:] + points[:1]))
out = {'errors': [e.message for e in audit.errors], 'dimensions': [], 'hatches': [], 'dimstyles': [s.dxf.name for s in doc.dimstyles]}
for e in msp:
    if e.dxftype() == 'DIMENSION':
        block = doc.blocks.get(e.dxf.geometry)
        out['dimensions'].append({'type': e.dimtype, 'raw': e.dxf.dimtype, 'block': e.dxf.geometry, 'style': e.dxf.dimstyle, 'text': e.dxf.text,
            'measurement': e.dxf.get('actual_measurement'), 'blockTypes': [b.dxftype() for b in block],
            'rendered': False})
    if e.dxftype() == 'HATCH':
        loops = []
        for p in zpath.from_hatch(e):
            loops.append(area(list(p.flattening(0.001))))
        out['hatches'].append({'edgeTypes': [[getattr(edge, 'EDGE_TYPE', None) or str(getattr(edge, 'type', '')) for edge in (p.edges if hasattr(p, 'edges') else [])] for p in e.paths], 'areas': loops})
print(json.dumps(out))
`;

function ezdxfAvailable(): boolean {
  const probe = spawnSync(
    'python3',
    ['-I', '-c', "import sys, os\nif os.environ.get('EZDXF_PATH'): sys.path.insert(0, os.environ['EZDXF_PATH'])\nimport ezdxf"],
    { encoding: 'utf8' },
  );
  return probe.status === 0;
}

const available = ezdxfAvailable();

interface Report {
  errors: string[];
  dimensions: Array<{
    type: number;
    raw: number;
    block: string;
    style: string;
    text: string;
    measurement: number | null;
    blockTypes: string[];
  }>;
  hatches: Array<{ edgeTypes: string[][]; areas: number[] }>;
  dimstyles: string[];
}

function readBack(doc: CadDocument): Report {
  const dxf = (execute(doc, 'export_dxf', {}).data as { dxf: string }).dxf;
  const dir = mkdtempSync(join(tmpdir(), 'llull-ezdxf-'));
  try {
    const file = join(dir, 'drawing.dxf');
    writeFileSync(file, dxf);
    const run = spawnSync('python3', ['-I', '-c', SCRIPT, file], { encoding: 'utf8' });
    if (run.status !== 0) throw new Error(run.stderr);
    return JSON.parse(run.stdout) as Report;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe.skipIf(requireTool('python:ezdxf', available))('export_dxf read back by ezdxf', () => {
  it('opens and audits clean; every DIMENSION has its type, block reference, style and a populated anonymous block', () => {
    let doc = referenceDoc();
    const styled = execute(doc, 'create_dimension_style', { name: 'ISO 3.5', textHeight: 3.5, arrowStyle: 'tick', precision: 2 });
    doc = styled.document;
    const style = (styled.data as { styleId: string }).styleId;
    for (const spec of [
      { dimensionKind: 'linear', entityIds: ['p1', 'p2'], offset: 3 },
      { dimensionKind: 'linear', entityIds: ['p1', 'p3'], style },
      { dimensionKind: 'aligned', entityIds: ['p1', 'p2'], offset: 2, label: '<> TYP' },
      { dimensionKind: 'radial', entityIds: ['c1'] },
      { dimensionKind: 'diameter', entityIds: ['c1'] },
      { dimensionKind: 'angular', entityIds: ['l1', 'l2'] },
      { dimensionKind: 'angular', entityIds: ['p1', 'p2', 'p3'] },
    ])
      doc = withDimension(doc, spec).doc;
    const report = readBack(doc);
    expect(report.errors).toEqual([]);
    expect(report.dimstyles.sort()).toEqual(['ISO 3.5', 'Standard']);
    expect(report.dimensions.map((dim) => dim.type)).toEqual([0, 0, 1, 4, 3, 2, 5]);
    expect(report.dimensions.map((dim) => dim.raw)).toEqual([160, 160, 161, 164, 163, 162, 165]);
    expect(report.dimensions.map((dim) => dim.block)).toEqual(['*D1', '*D2', '*D3', '*D4', '*D5', '*D6', '*D7']);
    expect(report.dimensions.map((dim) => dim.style)).toEqual([
      'Standard',
      'ISO 3.5',
      'Standard',
      'Standard',
      'Standard',
      'Standard',
      'Standard',
    ]);
    expect(report.dimensions[2]?.text).toBe('<> TYP');
    for (const dim of report.dimensions) {
      expect(dim.blockTypes.at(-1)).toBe('MTEXT');
      expect(dim.blockTypes.length).toBeGreaterThan(2);
    }
    expect(report.dimensions[0]?.measurement).toBeCloseTo(10, 9);
  });

  it('reads every HATCH edge path with the areas of the exact curves (arcs, clockwise arcs, oblique ellipse quarters, Béziers)', () => {
    const cases = [
      { chain: concavePlate(), area: 91, tolerance: 1e-3 },
      { chain: concaveEllipsePlate(), area: 100 - 3 * Math.PI - 9 * (1 - Math.PI / 4), tolerance: 1e-3 },
      { chain: roundedPlate(), area: 200 - (4 - Math.PI) * 4, tolerance: 1e-3 },
      { chain: ellipseChain([10, 10], [6, 0], [0, 3]), area: Math.PI * 18, tolerance: 1e-3 },
      { chain: ellipseChain([3, -2], [4, 1], [-1, 2]), area: Math.PI * 9, tolerance: 1e-3 },
      { chain: ellipseChain([3, -2], [-1, 2], [4, 1]), area: Math.PI * 9, tolerance: 1e-3 },
      { chain: bezierCircle([0, 0], 5), area: Math.PI * 25, tolerance: 2e-3 },
      {
        chain: wavySlab(),
        area: Math.abs(polygonArea((regionOf('w', [wavySlab()], null) as RegionEntity).loops[0] as never)),
        tolerance: 0.02,
      },
    ];
    const doc: CadDocument = {
      ...createEmptyDocument(),
      entities: Object.fromEntries(
        cases.map(({ chain }, index) => [`r${index}`, regionOf(`r${index}`, [chain], { pattern: 'solid', angle: 0, spacing: 1 })]),
      ),
      order: cases.map((_, index) => `r${index}`),
    };
    const report = readBack(doc);
    expect(report.errors).toEqual([]);
    expect(report.hatches).toHaveLength(cases.length);
    cases.forEach(({ area, tolerance }, index) => {
      const [measured] = report.hatches[index]?.areas ?? [];
      expect(Math.abs(measured ?? 0), `case ${index}`).toBeGreaterThan(area * (1 - tolerance));
      expect(Math.abs(measured ?? 0), `case ${index}`).toBeLessThan(area * (1 + tolerance));
    });
  });
});
