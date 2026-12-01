/**
 * export_step keeps non-ASCII part names (QUALITY_GATES defect 15) now that the exact kernel writes the STEP (LC2): every name survives
 * export_step -> import_step unchanged (Latin-1, CJK, emoji, apostrophes, backslashes) and none comes out double-encoded. Runs on the native
 * kernel; skipped without the `llull-kernel` binary.
 */

import { expect, it } from 'vitest';
import { createEmptyDocument, type CadDocument } from '@core/model/types';
import { execute } from '@core/commands/registry';
import { defaultContext } from '@core/commands/context';
import type { ExecutionContext } from '@core/commands/types';
import { exportStepFile } from '@protocol/index';
import { describeNative, liveKernels } from './kernelTestSupport';

function documentWith(names: readonly string[]): CadDocument {
  let doc = createEmptyDocument();
  for (const [index, name] of names.entries()) {
    const added = execute(doc, 'add_box', { size: [10, 10, 10], position: [index * 20, 0, 0] });
    doc = execute(added.document, 'set_entity_name', { id: added.affected[0] ?? '', name }).document;
  }
  return doc;
}

describeNative('non-ASCII names through the native STEP writer and reader', () => {
  const kernels = liveKernels();
  const ctx = (): ExecutionContext => ({ ...defaultContext(), kernel: kernels.occt });

  async function roundTrip(names: readonly string[]): Promise<{ text: string; imported: string[] }> {
    const doc = documentWith(names);
    const file = await exportStepFile(() => doc, null, { save: false, context: ctx() });
    if ('error' in file) throw new Error(file.error);
    const read = execute(createEmptyDocument(), 'tessellate_step', { stepBase64: file.stepBase64 }, ctx());
    const bodies = (read.data as { bodies?: unknown[] } | undefined)?.bodies;
    if (bodies === undefined) throw new Error(read.summary);
    const landed = execute(createEmptyDocument(), 'import_mesh', { bodies });
    return {
      text: Buffer.from(file.stepBase64, 'base64').toString('latin1'),
      imported: landed.document.order.map((id) => landed.document.entities[id]?.name ?? ''),
    };
  }

  it('writes Ø20 Welle without double encoding and reads it back as the same name', async () => {
    const { text, imported } = await roundTrip(['Ø20 Welle', 'plain']);
    expect(text).not.toContain('Ã');
    expect([...imported].sort()).toEqual(['plain', 'Ø20 Welle'].sort());
  }, 120_000);

  it('keeps CJK, emoji, apostrophes and backslashes', async () => {
    const names = ['部品', 'cup 😀', "O'Brien", 'a\\b'];
    const { imported } = await roundTrip(names);
    expect([...imported].sort()).toEqual([...names].sort());
  }, 120_000);
});
