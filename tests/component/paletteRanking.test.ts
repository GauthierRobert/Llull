import { describe, it, expect } from 'vitest';
import { allPaletteItems, searchPaletteItems } from '@ui/components/commandPalette/paletteItems';

describe('palette typed-query ranking', () => {
  const items = allPaletteItems();

  it('a command that fits the selection wins an equal match ("fillet" with a solid selected is the solid fillet)', () => {
    const plain = searchPaletteItems(items, 'fillet', []).map((item) => item.id);
    expect(plain).toContain('command:fillet_2d');
    expect(plain).toContain('command:fillet_edge');
    const [first] = searchPaletteItems(items, 'fillet', [], ['command:fillet_edge']);
    expect(first?.id).toBe('command:fillet_edge');
    const [first2d] = searchPaletteItems(items, 'fillet', [], ['command:fillet_2d']);
    expect(first2d?.id).toBe('command:fillet_2d');
  });

  it('a recent command breaks a tie, but the bonus never lets a non-match in', () => {
    const [first] = searchPaletteItems(items, 'fillet', ['command:fillet_edge']);
    expect(first?.id).toBe('command:fillet_edge');
    expect(searchPaletteItems(items, 'zzqx', ['command:fillet_edge'], ['command:fillet_edge'])).toEqual([]);
  });
});
