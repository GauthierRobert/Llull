/** `import_pcf as route` reads the file in world coordinates whatever the active coordinate frame is (S3P-CRD-02). */
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import type { CadDocument } from '@core/model/types';
import { apply } from '../../../helpers/commandAssertions';
import { cs150Document } from '../piping/rteFixtures';

const HEADER = 'ISOGEN-FILES ISOGEN.FLS\nUNITS-BORE MM\nUNITS-CO-ORDS MM\nPIPELINE-REFERENCE E-1\n    PIPING-SPEC CS150\n';
const text = `${HEADER}PIPE\n    COMPONENT-IDENTIFIER 1\n    END-POINT 0.0 0.0 0.0 100 BW\n    END-POINT 3000.0 0.0 0.0 100 BW\n`;

const runPoints = (doc: CadDocument): number[][][] =>
  Object.values(doc.plant?.piping?.runs ?? {}).map((run) => [[...run.start.point], [...run.end.point]]);

describe('import_pcf as route under an active frame', () => {
  const imported = (doc: CadDocument): number[][][] => {
    const result = execute(doc, 'import_pcf', { text, as: 'route', spec: 'CS150' });
    expect(result.rejected, result.summary).toBeUndefined();
    return runPoints(result.document);
  };

  it('lands at the world points of the file with a rotated system, an alignment or a ship frame active', () => {
    const plain = imported(cs150Document());
    expect(plain).toEqual([
      [
        [0, 0, 0],
        [3000, 0, 0],
      ],
    ]);
    const rotated = apply(cs150Document(), 'define_coordinate_system', { name: 'P90', origin: [1000, 2000, 0], rotationDegCcw: 90 });
    expect(imported(apply(rotated, 'set_active_coordinate_system', { frame: 'P90' }))).toEqual(plain);
    const alignment = apply(cs150Document(), 'define_alignment_frame', { name: 'A' });
    expect(imported(apply(alignment, 'set_active_coordinate_system', { frame: 'A' }))).toEqual(plain);
    const ship = apply(cs150Document(), 'define_ship_frames', { name: 'AFT', spacingMm: 700, axes: { x: 'aft' } });
    expect(imported(apply(ship, 'set_active_coordinate_system', { frame: 'AFT' }))).toEqual(plain);
  });
});
