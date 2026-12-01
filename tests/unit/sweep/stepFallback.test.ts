/** export_step writes a sweep through the exact OCC kernel (no generated code in between, LC2), saves through the files port, and names a missing kernel. */

import { afterEach, describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { setGeometryKernel } from '@core/geometry/kernel';
import { createEmptyDocument } from '@core/model/types';
import { exportStepFile, type ExchangeFilesPort } from '@protocol/exchangeTools';
import { fakeKernel } from '../../helpers/fakeKernel';

afterEach(() => setGeometryKernel(null));

const doc = execute(createEmptyDocument(), 'sweep_profile', {
  path: [
    [0, 0, 0],
    [0, 0, 40],
  ],
  radius: 3,
}).document;

const STEP = 'ISO-10303-21;\nEND-ISO-10303-21;\n';

function recordingFiles(): { files: ExchangeFilesPort; written: string[] } {
  const written: string[] = [];
  return {
    written,
    files: {
      readExchangeFile: () => Promise.reject(new Error('unused')),
      writeExchangeFile: (fileName) => {
        written.push(fileName);
        return Promise.resolve(`/exchange/${fileName}`);
      },
    },
  };
}

describe('export_step on the exact kernel', () => {
  it('writes the sweep as STEP text, returned as base64 with its byte count', async () => {
    setGeometryKernel(fakeKernel({ step: STEP }));
    const file = await exportStepFile(() => doc, null, { name: 'part' });
    expect('error' in file).toBe(false);
    if ('error' in file) return;
    expect(file.fileName).toBe('part.step');
    expect(file.bytes).toBe(STEP.length);
    expect(file.summary).toContain('exact B-rep via the OCC kernel');
    expect(file.summary).toContain('returned as data.stepBase64');
    expect(Buffer.from(file.stepBase64, 'base64').toString()).toBe(STEP);
  });

  it('honours save: the STEP is written into the exchange directory and savedTo is returned', async () => {
    setGeometryKernel(fakeKernel({ step: STEP }));
    const { files, written } = recordingFiles();
    const saved = await exportStepFile(() => doc, files, { name: 'part' });
    expect('error' in saved).toBe(false);
    if ('error' in saved) return;
    expect(saved.savedTo).toBe('/exchange/part.step');
    expect(saved.summary).toContain('saved to /exchange/part.step.');
    expect(saved.summary).not.toContain('returned as data.stepBase64');
    const unsaved = await exportStepFile(() => doc, files, { name: 'part', save: false });
    expect('error' in unsaved ? 'error' : unsaved.savedTo).toBeUndefined();
    expect(written).toEqual(['part.step']);
  });

  it('without a kernel the error says so and is flagged unavailable (REST 503)', async () => {
    const file = await exportStepFile(() => doc, null, {});
    expect('error' in file).toBe(true);
    if (!('error' in file)) return;
    expect(file.error).toMatch(/^export_step: geometry kernel not available/);
    expect(file.unavailable).toBe(true);
  });

  it('a model without solids is an error of the model, not of the host', async () => {
    setGeometryKernel(fakeKernel({ step: STEP }));
    const file = await exportStepFile(() => createEmptyDocument(), null, {});
    expect('error' in file).toBe(true);
    if (!('error' in file)) return;
    expect(file.unavailable).toBe(false);
  });
});
