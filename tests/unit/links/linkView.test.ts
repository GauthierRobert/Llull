import { describe, expect, it } from 'vitest';
import type { DocumentLink } from '@core/model/documentLink';
import type { Component, Entity } from '@core/model/types';
import {
  hiddenLinkInstances,
  linksByInstance,
  tiledLinkInstances,
  visibleMembers,
  withLinkAppearance,
} from '@ui/viewport/3d/links/linkView';

function link(id: string, over: Partial<DocumentLink['overrides']> = {}, tiled = false): DocumentLink {
  return {
    id,
    name: id,
    source: { path: '', key: 'k', units: 'mm', entities: 1, triangles: 10 },
    componentId: `comp-${id}`,
    instanceId: `inst-${id}`,
    overrides: { visible: true, ...over },
    ...(tiled && { tiles: { key: 't', tiles: 1, levels: 1, triangles: 10, bounds: { min: [0, 0, 0], max: [1, 1, 1] }, rootError: 0 } }),
  };
}

describe('linkView', () => {
  it('indexes links by instance, separating hidden and tiled ones', () => {
    const links = { a: link('a'), b: link('b', { visible: false }), c: link('c', {}, true), d: link('d', { visible: false }, true) };
    const byInstance = linksByInstance(links);
    expect(byInstance.get('inst-a')?.id).toBe('a');
    expect([...hiddenLinkInstances(byInstance)].sort()).toEqual(['inst-b', 'inst-d']);
    expect([...tiledLinkInstances(byInstance)]).toEqual(['inst-c']);
    expect(linksByInstance(undefined).size).toBe(0);
  });

  it('skips hidden members of the main component only', () => {
    const component = { id: 'comp-a', name: 'a', entities: {}, order: ['e1', 'e2', 'e3'] } as Component;
    const hidden = link('a', { hiddenEntityIds: ['e2'] });
    expect(visibleMembers(component, hidden).order).toEqual(['e1', 'e3']);
    expect(visibleMembers({ ...component, id: 'comp-a.x' }, hidden).order).toEqual(['e1', 'e2', 'e3']);
    expect(visibleMembers(component, link('a'))).toBe(component);
    expect(visibleMembers(component, undefined)).toBe(component);
  });

  it('applies the appearance override to solids, not to nested instances', () => {
    const appearance = { baseColor: { value: '#ff0000' } } as NonNullable<DocumentLink['overrides']['appearance']>;
    const tinted = link('a', { appearance });
    const box = { id: 'b', kind: 'box' } as Entity;
    const nested = { id: 'i', kind: 'instance' } as Entity;
    expect(withLinkAppearance(box, tinted).appearance).toBe(appearance);
    expect(withLinkAppearance(nested, tinted)).toBe(nested);
    expect(withLinkAppearance(box, link('a'))).toBe(box);
  });
});
