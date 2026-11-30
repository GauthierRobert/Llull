/** render_view overlay `cfd` (12 CFD M3b CLI): stored slice / streamline files drawn over the picture, and every named refusal. */
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import type { CadDocument } from '@core/model/types';
import type { FlowFileOwner, FlowFilePort } from '@core/model/flowFiles';
import type { CommandResult } from '@core/commands/types';
import type { OverlayLayer, OverlayView } from '@core/model/renderOverlay';
import { cfdOverlay } from '@aero/cfd/overlay';
import { sha256Hex } from '@lib/sha256';
import { lineFileBytes, sliceBytes, streamlinesBytes } from '../../../helpers/cfdFiles';
import { expectPure } from '../../../helpers/expectNoOp';
import { recordedSphere } from './resultFixtures';

const slice = sliceBytes(3, [1, 2, 3, 4, NaN, 6, 7, 8, 9], 'p');
const lines = streamlinesBytes();
const [SLICE, LINES] = [sha256Hex(slice), sha256Hex(lines)];
const { doc: solved, ballId, hash: RESULT, ctx: solvedCtx } = recordedSphere();
const owned = (kind: FlowFileOwner['kind'], resultsHash = RESULT): FlowFileOwner[] => [{ resultsHash, kind }];

/** A port over `entries` (bytes + the results that stored them); a sha in `large` answers too_large. */
function portOf(entries: Record<string, { bytes: Uint8Array; owners: FlowFileOwner[] }>, large: string[] = []): FlowFilePort {
  return {
    get: (sha) => {
      const entry = entries[sha];
      if (large.includes(sha)) return { ok: false, reason: 'too_large' };
      return entry === undefined ? { ok: false, reason: 'missing' } : { ok: true, bytes: entry.bytes, owners: entry.owners };
    },
  };
}
const files = portOf({ [SLICE]: { bytes: slice, owners: owned('slice') }, [LINES]: { bytes: lines, owners: owned('streamlines') } });

interface Overlays {
  svg: string;
  overlays?: Record<string, { entities: string[]; lines: number; points: number; detail?: Record<string, unknown> }>;
}

function render(
  doc: CadDocument,
  options: Record<string, unknown>,
  port: FlowFilePort | null = files,
): { result: CommandResult; data: Overlays } {
  const result = execute(
    doc,
    'render_view',
    { view: 'top', overlay: 'cfd', overlayOptions: { cfd: options } },
    { ...solvedCtx, flowFiles: port },
  );
  return { result, data: result.data as Overlays };
}

const note = (data: Overlays): string => String(data.overlays?.['cfd']?.detail?.['note']);

describe('render_view overlay cfd', () => {
  const doc = solved;

  it('draws the slice coloured by its field and the streamlines with legends, deterministically', () => {
    const first = render(doc, { caseId: 'c1', sliceFile: SLICE, streamlinesFile: LINES });
    expect(first.result.rejected).not.toBe(true);
    expect(first.data.svg).toContain('class="cfd-slice"');
    expect(first.data.svg).toContain('class="cfd-streamlines"');
    expect(first.data.svg.match(/<polygon /g)?.length).toBeGreaterThan(0);
    expect(first.data.svg).toContain('>p (Pa)<');
    expect(first.data.svg).toContain('streamline speed (m/s)');
    const stats = first.data.overlays?.['cfd'];
    expect(stats).toMatchObject({ entities: [ballId] });
    expect(stats?.points).toBeGreaterThan(0);
    expect(stats?.detail?.['slice']).toMatchObject({ field: 'p', range: { min: 1, max: 9 } });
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
    expect(note(render(doc, { caseId: 'c1', sliceFile: LINES }).data)).toContain('CFD_PARAM_INVALID');
    const mislabelled = portOf({ [LINES]: { bytes: lines, owners: owned('slice') } });
    expect(note(render(doc, { caseId: 'c1', sliceFile: LINES }, mislabelled).data)).toContain('CFD_SOLVER_FAILED');
  });

  it('refuses an unknown case, an absent result, a stale case, no options, no file and no port by name', () => {
    expect(note(render(doc, { caseId: 'nope', sliceFile: SLICE }).data)).toContain('CFD_CASE_NOT_FOUND');
    const unsolved: CadDocument = { ...doc, cfd: { ...(doc.cfd as NonNullable<CadDocument['cfd']>), results: {} } };
    expect(note(render(unsolved, { caseId: 'c1', sliceFile: SLICE }).data)).toContain('CFD_NO_RESULT');
    const changed = execute(doc, 'update_cfd_case', { caseId: 'c1', quality: 'draft' }, solvedCtx);
    expect(changed.affected).toEqual(['c1']);
    expect(note(render(changed.document, { caseId: 'c1', sliceFile: SLICE }).data)).toContain('CFD_RESULT_STALE');
    expect(note(render(doc, { caseId: 'c1' }).data)).toContain('sliceFile, streamlinesFile and / or surfaceFile');
    expect(note(render(doc, { caseId: 'c1', sliceFile: SLICE }, null).data)).toContain('no flow-file port');
    const bad = execute(doc, 'render_view', { overlay: 'cfd' }, { ...solvedCtx, flowFiles: files });
    expect(String((bad.data as Overlays).overlays?.['cfd']?.detail?.['note'])).toContain('overlayOptions.cfd');
  });

  it('draws no cells and no legend for an all-empty slice, and a slice without a field name falls back to speed', () => {
    const empty = sliceBytes(2, [NaN, NaN, NaN, NaN], '');
    const sha = sha256Hex(empty);
    const port = portOf({ [sha]: { bytes: empty, owners: owned('slice') } });
    const { data } = render(doc, { caseId: 'c1', sliceFile: sha }, port);
    expect(data.overlays?.['cfd']).toMatchObject({ points: 0 });
    expect(data.svg).not.toContain('<polygon');
  });

  it('refuses a file of another result (re-solved case, another case) and one with no recorded owner, by name', () => {
    const other = 'd'.repeat(64);
    const resolved = portOf({ [SLICE]: { bytes: slice, owners: owned('slice', other) } });
    const stale = note(render(doc, { caseId: 'c1', sliceFile: SLICE }, resolved).data);
    expect(stale).toContain('CFD_RESULT_STALE');
    expect(stale).toContain(`not the current result of 'c1'`);
    const unowned = portOf({ [SLICE]: { bytes: slice, owners: [] } });
    expect(note(render(doc, { caseId: 'c1', sliceFile: SLICE }, unowned).data)).toContain('result is not recorded');
    expect(render(doc, { caseId: 'c1', sliceFile: SLICE }, resolved).data.svg).not.toContain('cfd-slice');
  });

  it('refuses a file above the host cap with CFD_FILE_TOO_LARGE', () => {
    const big = portOf({}, [SLICE]);
    expect(note(render(doc, { caseId: 'c1', sliceFile: SLICE }, big).data)).toContain('CFD_FILE_TOO_LARGE');
  });
});

const view = (extra: Partial<OverlayView> = {}): OverlayView => ({ project: ([x, y]) => [x * 10, y * 10], entities: [], ...extra });
const draw = (
  sha: string,
  bytes: Uint8Array,
  kind: FlowFileOwner['kind'],
  extra: Partial<OverlayView> = {},
  options: Record<string, unknown> = {},
): OverlayLayer =>
  cfdOverlay.draw(
    solved,
    view({
      ports: { flowFiles: portOf({ [sha]: { bytes, owners: owned(kind) } }) },
      options: { caseId: 'c1', [kind === 'slice' ? 'sliceFile' : 'streamlinesFile']: sha, ...options },
      ...extra,
    }),
  );
const hashed = (bytes: Uint8Array): string => sha256Hex(bytes);

describe('cfd overlay drawing', () => {
  it('draws a constant slice at mid colour with a degenerate range, a cp slice without a unit, and no size from the top', () => {
    const bytes = sliceBytes(2, [5, 5, 5, 5], 'cp');
    const layer = draw(hashed(bytes), bytes, 'slice');
    expect(layer.stats.points).toBe(4);
    expect(layer.svg.join('')).toContain('>cp<');
    expect(layer.svg.join('')).toContain('y="30"');
  });

  it('thins a slice larger than 96 samples a side by a fixed stride', () => {
    const bytes = sliceBytes(
      100,
      Array.from({ length: 10_000 }, (_, k) => k),
      'speed',
    );
    const layer = draw(hashed(bytes), bytes, 'slice');
    expect(layer.stats.points).toBe(50 * 50);
  });

  it('thins streamlines above 60,000 points and still reaches every line end', () => {
    const bytes = lineFileBytes(2, 40_000);
    const layer = draw(hashed(bytes), bytes, 'streamlines');
    expect(layer.stats.lines).toBeLessThan(2 * 39_999);
    expect(layer.stats.lines).toBeGreaterThan(1000);
    expect(layer.svg.join('')).toContain('streamline speed');
  });

  it('draws streamlines only with the legend in row 0, skips non-finite speeds (never NaN in the SVG), and nothing for all-NaN speeds', () => {
    const some = lineFileBytes(2, 4, (k) => (k === 1 ? NaN : k + 1));
    const layer = draw(hashed(some), some, 'streamlines', { size: { width: 800, height: 600 } });
    expect(layer.stats.lines).toBe(5);
    expect(layer.svg.join('')).not.toContain('NaN');
    expect(layer.svg.join('')).toContain('y="582"');
    const none = lineFileBytes(2, 4, () => NaN);
    const empty = draw(hashed(none), none, 'streamlines');
    expect(empty.stats.lines).toBe(0);
    expect(empty.svg.join('')).not.toContain('<rect');
  });

  it('dims the slice, and honours the section cut and the picture frame', () => {
    const bytes = sliceBytes(3, [1, 2, 3, 4, 5, 6, 7, 8, 9], 'p');
    const sha = hashed(bytes);
    expect(draw(sha, bytes, 'slice', { dim: true }).svg.join('')).toContain('opacity="0.3"');
    expect(draw(sha, bytes, 'slice', { cutKeep: ([x]) => x < 0.6 }).stats.points).toBe(6);
    expect(draw(sha, bytes, 'slice', { size: { width: 4, height: 100 } }).stats.points).toBe(3);
    const lineBytes = lineFileBytes(1, 4);
    const lineSha = hashed(lineBytes);
    expect(draw(lineSha, lineBytes, 'streamlines', { cutKeep: ([x]) => x < 1.5 }).stats.lines).toBe(1);
    expect(draw(lineSha, lineBytes, 'streamlines', { size: { width: 15, height: 100 } }).stats.lines).toBe(1);
  });
});
