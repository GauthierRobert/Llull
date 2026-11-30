import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseMaterialLibrary } from '@core/commands/materials/libraryFormat';
import { createEmptyDocument } from '@core/model/types';
import { PACK, dataOf, run } from './fixtures';

const read = (file: string): unknown => JSON.parse(readFileSync(path.resolve(PACK, file), 'utf8'));
const seed = JSON.parse(readFileSync(path.resolve(__dirname, '../../../packages/domain-aero/data/seed.llull-matlib.json'), 'utf8')) as {
  id: string;
  version: string;
};
const plan = read('plans/compare_bracket_materials_proposed.json') as { command: string; params: Record<string, unknown> }[];
const importStep = plan.find((entry) => entry.command === 'import_material_library');

describe('the library pinned in compare_bracket_materials_proposed.json is the bundled seed library', () => {
  it('names the seed id, version and the sha256 of its canonical JSON', () => {
    const parsed = parseMaterialLibrary(seed);
    expect(parsed.ok).toBe(true);
    expect(importStep?.params).toEqual({ libraryId: seed.id, version: seed.version, sha256: parsed.ok ? parsed.sha256 : '' });
  });

  it('an import with that sha256 is accepted, with a different one it is refused', () => {
    const library = { ...seed } as Record<string, unknown>;
    const params = importStep?.params ?? {};
    const doc = createEmptyDocument();
    const accepted = run(doc, 'import_material_library', { library, sha256: params['sha256'] });
    expect(accepted.rejected).not.toBe(true);
    expect(accepted.affected).toEqual([]);
    const wrong = run(doc, 'import_material_library', { library, sha256: '0'.repeat(64) });
    expect(wrong.document).toBe(doc);
    expect(wrong.summary).toMatch(/sha256|hash/i);
  });

  it('with the seed imported inline (same sha256): both candidates are excluded for missing E and Fty (Ti also density), nothing is ranked', () => {
    let doc = createEmptyDocument();
    for (const entry of plan) {
      const params = entry.command === 'import_material_library' ? { library: seed, sha256: entry.params['sha256'] } : entry.params;
      const result = run(doc, entry.command, params);
      expect(result.rejected, entry.command).not.toBe(true);
      doc = result.document;
      if (entry.command === 'compare_materials') {
        const data = dataOf(result);
        expect(data['ranked']).toEqual([]);
        expect(
          (data['excluded'] as { material: string; code: string; missing: string[] }[]).map((row) => [row.material, row.code, row.missing]),
        ).toEqual([
          ['aa7075_t6', 'SEL_PROPERTY_MISSING', ['E', 'Fty']],
          ['ti6al4v_annealed', 'SEL_PROPERTY_MISSING', ['E', 'density', 'Fty']],
        ]);
      }
    }
  });
});
