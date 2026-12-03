/** export_ifc past the string limit: written in chunks to the host file sink, byte-identical to the text a small export returns; refused without a sink. */
import { afterEach, describe, expect, it } from 'vitest';
import { defaultContext } from '@core/commands/context';
import { execute } from '@core/commands/registry';
import type { ExportFilePort } from '@core/commands/types';
import { createEmptyDocument, type CadDocument } from '@core/model/types';
import { type IfcExport, ifcTextLimits } from '@aec/building/exchange/ifcBuild';
import { drawHouseWalls, run } from '../../helpers/runFixtures';

function house(): CadDocument {
  let doc = run(createEmptyDocument(), 'set_project_info', { name: 'Maison', author: 'A', date: '2026-10-01' });
  doc = run(doc, 'add_level', { name: 'RDC' });
  doc = drawHouseWalls(doc);
  doc = run(doc, 'add_door', { wallId: 'wall-1', offset: 2000 });
  return run(doc, 'add_column', { location: [5000, 4000] });
}

const normalLimit = ifcTextLimits.stringChars;
afterEach(() => {
  ifcTextLimits.stringChars = normalLimit;
});

describe('export_ifc over the string limit', () => {
  it('writes the same bytes to the file sink in chunks', () => {
    const doc = house();
    const whole = (execute(doc, 'export_ifc', {}).data as IfcExport).ifc;
    expect(whole.length).toBeGreaterThan(1000);
    const chunks: Uint8Array[] = [];
    const sink: ExportFilePort = {
      open: () => ({
        write: (chunk) => void chunks.push(chunk),
        patch: () => undefined,
        close: () => ({ path: '/exports/maison.ifc' }),
        abort: () => undefined,
      }),
    };
    ifcTextLimits.stringChars = 10;
    const result = execute(doc, 'export_ifc', {}, { ...defaultContext(), exportFiles: sink });
    const data = result.data as IfcExport;
    expect(result.rejected).toBeUndefined();
    expect(data.ifc).toBe('');
    expect(data.file).toEqual({ path: '/exports/maison.ifc', bytes: whole.length });
    expect(chunks.length).toBeGreaterThan(2);
    expect(Buffer.concat(chunks).toString('utf8')).toBe(whole);
  });

  it('is refused with EXPORT_SINK_UNAVAILABLE and no data without a sink; the document is unchanged', () => {
    const doc = house();
    ifcTextLimits.stringChars = 10;
    const result = execute(doc, 'export_ifc', {});
    expect(result.rejected).toBe(true);
    expect(result.summary).toContain('EXPORT_SINK_UNAVAILABLE');
    expect(result.document).toBe(doc);
  });

  it('a sink that cannot open a file leaves the same refusal', () => {
    const doc = house();
    ifcTextLimits.stringChars = 10;
    const result = execute(doc, 'export_ifc', {}, { ...defaultContext(), exportFiles: { open: () => null } });
    expect(result.rejected).toBe(true);
  });
});
