/**
 * VIZ1-a golden digests: `render_view` of three scenes (a bracket, a plant skid, a 2D + 3D sheet) in the presentation look, and the
 * engineering look of the same scenes, which must stay byte for byte what it was before the look existed (the engineering digests below
 * were produced by the unmodified parent commit 3b3e4ba3e and re-checked against this code). A change of a presentation digest is a visible change of the
 * look: bump `PRESENTATION_LOOK_VERSION` and update the digests.
 */
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { createEmptyDocument, type CadDocument } from '@core/model/types';
import { apply } from '../helpers/commandAssertions';
import { drumParams, mmDocument, separatorParams } from '../unit/plant/equipment/equipmentFixtures';

function bracket(): CadDocument {
  let doc = createEmptyDocument();
  doc = apply(doc, 'add_box', { size: [60, 40, 6], color: '#c05030' });
  doc = apply(doc, 'add_box', { size: [6, 40, 30], position: [-27, 0, 18], color: '#3070c0' });
  return apply(doc, 'add_cylinder', { radius: 8, height: 20, position: [10, 0, 13], color: '#40a060' });
}

function skid(): CadDocument {
  return apply(apply(mmDocument(), 'add_vessel', separatorParams), 'add_vessel', drumParams);
}

function sheet(): CadDocument {
  let doc = apply(createEmptyDocument(), 'add_box', { size: [40, 20, 12], color: '#c05030' });
  doc = apply(doc, 'draw_polyline', {
    points: [
      [-40, -30],
      [40, 25],
      [10, 30],
    ],
  });
  return apply(doc, 'draw_rectangle', { position: [-30, 5, 0], width: 20, height: 10 });
}

const digest = (doc: CadDocument, params: Record<string, unknown>): string => {
  const result = execute(doc, 'render_view', { width: 320, height: 240, ...params });
  expect(result.error, result.summary).toBeUndefined();
  return (result.data as { svgSha256: string }).svgSha256;
};

const SCENES: Record<string, { doc: () => CadDocument; engineering: string; presentation: string }> = {
  bracket: {
    doc: bracket,
    engineering: 'b0e5ce5953893e967d186e29625ec98d4d5dae5ce50139663e84b0d3ad59b636',
    presentation: '2b17001ff9caf570856408d71ca69adb4dc2ce8a5d73f6b4322dea087830efd8',
  },
  skid: {
    doc: skid,
    engineering: 'a86557d32d811a1f941848cbd1ea73be92c84984fada55416a036c3ea5318cd9',
    presentation: 'b1cdc7b74e051530e0aac355b2fcb50b612a0e00db7fd13fa6108721f91dd1e3',
  },
  sheet: {
    doc: sheet,
    engineering: 'dc630f2027cae5a4b47bc33f93568b83728840c9ca32790c0b79fc17b6013d99',
    presentation: 'c51e3547d4461d11b8bb298e354a4157245b9a0287548f86d7b35c5c65a838f8',
  },
};

describe('presentation look golden digests', () => {
  for (const [name, scene] of Object.entries(SCENES))
    it(`${name}: engineering digest unchanged, presentation digest pinned`, () => {
      const doc = scene.doc();
      expect({ engineering: digest(doc, {}), presentation: digest(doc, { look: 'presentation' }) }).toEqual({
        engineering: scene.engineering,
        presentation: scene.presentation,
      });
      expect(digest(doc, { look: 'engineering' })).toBe(scene.engineering);
    });
});
