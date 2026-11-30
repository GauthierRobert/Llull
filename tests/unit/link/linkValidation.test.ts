import { describe, it, expect } from 'vitest';
import { createEmptyDocument, type CadDocument } from '@core/model/types';
import { execute } from '@core/commands/registry';
import { deserializeDocument, serializeDocument } from '@core/commands/persistence/serialization';
import { sourceDocument, sourceText } from '../../helpers/linkSource';

const host = (): CadDocument => ({ ...createEmptyDocument(), units: 'm' });

function linkedTwice(): { doc: CadDocument; first: string; second: string } {
  const one = execute(host(), 'link_document', { name: 'A', text: sourceText(sourceDocument(1)) });
  const two = execute(one.document, 'link_document', { name: 'B', text: sourceText(sourceDocument(2)) });
  return { doc: two.document, first: two.document.linkOrder![0]!, second: two.document.linkOrder![1]! };
}

type Raw = { document: { links: Record<string, Record<string, unknown>>; entities: Record<string, unknown> } };

function loadProblem(doc: CadDocument, patch: (raw: Raw) => void): string {
  const raw = JSON.parse(serializeDocument(doc)) as Raw;
  patch(raw);
  try {
    deserializeDocument(JSON.stringify(raw));
  } catch (error) {
    return (error as Error).message;
  }
  return '';
}

describe('link slice validation on load', () => {
  it('loads two valid links', () => {
    const { doc } = linkedTwice();
    expect(deserializeDocument(serializeDocument(doc)).linkOrder).toEqual(doc.linkOrder);
  });

  it('refuses two links claiming the same component or instance, naming the link', () => {
    const { doc, first, second } = linkedTwice();
    const sameComponent = loadProblem(doc, (raw) => (raw.document.links[second]!['componentId'] = doc.links![first]!.componentId));
    expect(sameComponent).toContain(`links['${second}']`);
    const sameInstance = loadProblem(doc, (raw) => (raw.document.links[second]!['instanceId'] = doc.links![first]!.instanceId));
    expect(sameInstance).toMatch(/links\['[^']+'\]/);
  });

  it('refuses a malformed or texture-referencing appearance override', () => {
    const { doc, first } = linkedTwice();
    const overrides =
      (appearance: unknown) =>
      (raw: Raw): void => {
        raw.document.links[first]!['overrides'] = { visible: true, appearance };
      };
    expect(loadProblem(doc, overrides({ ior: 9 }))).toContain(`links['${first}'].overrides.appearance`);
    expect(loadProblem(doc, overrides('painted'))).toContain(`links['${first}'].overrides.appearance must be an object`);
    expect(loadProblem(doc, overrides({ baseColor: { texture: 'tex-missing' } }))).toContain('unknown texture');
    expect(loadProblem(doc, overrides({ baseColor: { value: '#336699' }, libraryId: 'painted' }))).toBe('');
  });

  it('refuses hidden members that are not entities of the main component', () => {
    const { doc, first } = linkedTwice();
    const memberId = doc.components[doc.links![first]!.componentId]!.order[0]!;
    const hide =
      (ids: unknown) =>
      (raw: Raw): void => {
        raw.document.links[first]!['overrides'] = { visible: true, hiddenEntityIds: ids };
      };
    expect(loadProblem(doc, hide([memberId]))).toBe('');
    expect(loadProblem(doc, hide(['ghost']))).toContain(`links['${first}'].overrides.hiddenEntityIds: 'ghost'`);
    expect(loadProblem(doc, hide([7]))).toContain('hiddenEntityIds must be a list');
  });
});

describe('link tile set validation on load', () => {
  const tiles = (extra: Record<string, unknown> = {}): Record<string, unknown> => ({
    key: 'a'.repeat(64),
    tiles: 3,
    levels: 2,
    triangles: 12,
    bounds: { min: [0, 0, 0], max: [1, 1, 1] },
    rootError: 0.5,
    ...extra,
  });
  const withTiles =
    (value: unknown) =>
    (first: string) =>
    (raw: Raw): void => {
      raw.document.links[first]!['tiles'] = value;
    };

  it('loads a tile set with and without the member channel', () => {
    const { doc, first } = linkedTwice();
    expect(loadProblem(doc, withTiles(tiles())(first))).toBe('');
    expect(loadProblem(doc, withTiles(tiles({ memberChannel: true }))(first))).toBe('');
  });

  it('refuses a malformed tile set and a memberChannel that is not true', () => {
    const { doc, first } = linkedTwice();
    expect(loadProblem(doc, withTiles(tiles({ key: 'nope' }))(first))).toContain(`links['${first}'].tiles.key`);
    expect(loadProblem(doc, withTiles(tiles({ levels: 1.5 }))(first))).toContain('integer tiles, levels, triangles');
    expect(loadProblem(doc, withTiles(tiles({ memberChannel: false }))(first))).toContain(
      `links['${first}'].tiles.memberChannel must be true`,
    );
    expect(loadProblem(doc, withTiles(tiles({ memberChannel: 1 }))(first))).toContain('memberChannel must be true');
  });
});
