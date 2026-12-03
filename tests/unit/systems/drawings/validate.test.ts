/** Load-time validation of `doc.systems.drawings`: malformed slices are rejected with a path, never repaired; dangling sources are kept (reported by the checks). */
import { describe, expect, it } from 'vitest';
import { drawingsErrors } from '@aec/systems/drawings/validate';
import { drawingsDoc } from './seedDocs';

const slice = (): Record<string, unknown> => structuredClone(drawingsDoc().systems?.drawings) as unknown as Record<string, unknown>;

describe('drawingsErrors', () => {
  it('accepts a slice built by the commands and an absent slice', () => {
    expect(drawingsErrors(slice())).toEqual([]);
    expect(drawingsErrors(undefined)).toEqual([]);
  });

  it('rejects a wrong version, a non-object and bad enum values with their path', () => {
    expect(drawingsErrors({ ...slice(), version: 2 })[0]).toContain('systems.drawings.version');
    expect(drawingsErrors('nope')[0]).toContain('systems.drawings');
    const bad = slice();
    const record = Object.values(bad['drawings'] as Record<string, Record<string, unknown>>)[0] as Record<string, unknown>;
    record['paper'] = 'B7';
    record['views'] = [{ view: 'isometric' }];
    expect(drawingsErrors(bad).join('\n')).toContain('paper');
  });

  it('rejects an id that differs from its key, a missing order entry and a duplicate order id', () => {
    const renamed = slice();
    const drawings = renamed['drawings'] as Record<string, Record<string, unknown>>;
    const [key] = Object.keys(drawings) as [string];
    (drawings[key] as Record<string, unknown>)['id'] = 'other';
    expect(drawingsErrors(renamed).join('\n')).toContain('differs from its key');
    const unlisted = { ...slice(), drawingOrder: [] };
    expect(drawingsErrors(unlisted).join('\n')).toContain('drawingOrder');
    const twice = { ...slice(), styleOrder: ['equip', 'equip'], labelRuleOrder: ['who', 'who'] };
    expect(drawingsErrors(twice).join('\n')).toContain('duplicate ids');
  });

  it('keeps a drawing whose volume is gone (the checks report it)', () => {
    const dangling = slice();
    const drawings = dangling['drawings'] as Record<string, { source: Record<string, unknown> }>;
    for (const record of Object.values(drawings)) if (record.source['kind'] === 'volume') record.source['spaceId'] = 'space-gone';
    expect(drawingsErrors(dangling)).toEqual([]);
  });
});
