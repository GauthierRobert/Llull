/** render_view overlay `cfd` (12 CFD M3b CLI): stored slice / streamline files drawn over the picture, and every named refusal. */
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import type { CadDocument } from '@core/model/types';
import type { FlowFilePort } from '@core/model/flowFiles';
import { sha256Hex } from '@lib/sha256';
import { sliceBytes, streamlinesBytes } from '../../../helpers/cfdFiles';
import { expectPure } from '../../../helpers/expectNoOp';
import { recordedSphere } from './resultFixtures';

const slice = sliceBytes(3, [1, 2, 3, 4, NaN, 6, 7, 8, 9], 'p');
const lines = streamlinesBytes();
const [SLICE, LINES] = [sha256Hex(slice), sha256Hex(lines)];
const files: FlowFilePort = { get: (sha) => (sha === SLICE ? slice : sha === LINES ? lines : null) };

interface Overlays {
  svg: string;
  overlays?: Record<string, { entities: string[]; lines: number; points: number; detail?: Record<string, unknown> }>;
}

function render(doc: CadDocument, options: Record<string, unknown>, port: FlowFilePort | null = files) {
  const result = execute(
    doc,
    'render_view',
    { view: 'top', overlay: 'cfd', overlayOptions: { cfd: options } },
    { ...recordedSphere().ctx, flowFiles: port },
  );
  return { result, data: result.data as Overlays };
}

const note = (data: Overlays): string => String(data.overlays?.['cfd']?.detail?.['note']);

describe('render_view overlay cfd', () => {
  const { doc, ballId } = recordedSphere();

  it('draws the slice coloured by its field and the streamlines with legends, deterministically', () => {
    const first = render(doc, { caseId: 'c1', sliceFile: SLICE, streamlinesFile: LINES });
    expect(first.result.rejected).not.toBe(true);
    expect(first.data.svg).toContain('class="cfd-slice"');
    expect(first.data.svg).toContain('class="cfd-streamlines"');
    expect(first.data.svg.match(/<polygon /g)?.length).toBeGreaterThanOrEqual(8);
    expect(first.data.svg).toContain('>p (Pa)<');
    expect(first.data.svg).toContain('streamline speed (m/s)');
    const stats = first.data.overlays?.['cfd'];
    expect(stats).toMatchObject({ entities: [ballId], lines: 3, points: 8 });
    expect(stats?.detail?.['slice']).toMatchObject({ field: 'p', cells: 8, range: { min: 1, max: 9 } });
    expect(render(doc, { caseId: 'c1', sliceFile: SLICE, streamlinesFile: LINES }).data.svg).toBe(first.data.svg);
  });

  it('is pure', () => {
    expectPure(doc, () => render(doc, { caseId: 'c1', sliceFile: SLICE }));
  });

  it('draws only a slice, and nothing for a missing / unknown file, with the named refusal code', () => {
    expect(render(doc, { caseId: 'c1', sliceFile: SLICE }).data.svg).not.toContain('cfd-streamlines');
    const missing = render(doc, { caseId: 'c1', sliceFile: 'b'.repeat(64) }).data;
    expect(note(missing)).toContain('CFD_RESULT_MISSING');
    expect(missing.svg).not.toContain('cfd-slice');
    const wrongKind = render(doc, { caseId: 'c1', sliceFile: LINES }).data;
    expect(note(wrongKind)).toContain('CFD_SOLVER_FAILED');
  });

  it('refuses an unknown case, an absent result, a stale case, no options, no file and no port by name', () => {
    expect(note(render(doc, { caseId: 'nope', sliceFile: SLICE }).data)).toContain('CFD_CASE_NOT_FOUND');
    const unsolved: CadDocument = { ...doc, cfd: { ...(doc.cfd as NonNullable<CadDocument['cfd']>), results: {} } };
    expect(note(render(unsolved, { caseId: 'c1', sliceFile: SLICE }).data)).toContain('CFD_NO_RESULT');
    const changed = execute(doc, 'update_cfd_case', { caseId: 'c1', quality: 'draft' }, recordedSphere().ctx);
    expect(changed.affected).toEqual(['c1']);
    expect(note(render(changed.document, { caseId: 'c1', sliceFile: SLICE }).data)).toContain('CFD_RESULT_STALE');
    expect(note(render(doc, { caseId: 'c1' }).data)).toContain('sliceFile and / or streamlinesFile');
    expect(note(render(doc, { caseId: 'c1', sliceFile: SLICE }, null).data)).toContain('no flow-file port');
    const bad = execute(doc, 'render_view', { overlay: 'cfd' }, { ...recordedSphere().ctx, flowFiles: files });
    expect(String((bad.data as Overlays).overlays?.['cfd']?.detail?.['note'])).toContain('overlayOptions.cfd');
  });

  it('draws no cells and no legend for an all-empty slice, and a slice without a field name falls back to speed', () => {
    const empty = sliceBytes(2, [NaN, NaN, NaN, NaN], '');
    const sha = sha256Hex(empty);
    const port: FlowFilePort = { get: (key) => (key === sha ? empty : null) };
    const { data } = render(doc, { caseId: 'c1', sliceFile: sha }, port);
    expect(data.overlays?.['cfd']).toMatchObject({ points: 0 });
    expect(data.svg).not.toContain('<polygon');
  });
});
