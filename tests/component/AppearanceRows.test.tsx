import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { useStore } from '@ui/store';
import { type Entity, createEmptyDocument } from '@core/model/types';
import { AppearanceRows } from '@ui/panels/appearance/AppearanceRows';

const member = { id: 'm-1', kind: 'box', size: [1, 1, 1], position: [0, 0, 0], rotation: [0, 0, 0], tags: ['member'] } as unknown as Entity;

describe('AppearanceRows', () => {
  it('shows the channels of the appearance rule that matches the entity', () => {
    useStore.setState({
      document: {
        ...createEmptyDocument(),
        appearance: {
          textures: {},
          textureOrder: [],
          rules: [{ id: 'steel', tag: 'member', appearance: { baseColor: { value: '#c9a227' } } }],
        },
      },
    });
    render(
      <table>
        <tbody>
          <AppearanceRows entity={member} />
        </tbody>
      </table>,
    );
    expect(screen.getByText('Base colour')).toBeTruthy();
    expect(screen.getByText('#c9a227')).toBeTruthy();
  });

  it('renders nothing for an entity no rule, override or material styles', () => {
    useStore.setState({ document: createEmptyDocument() });
    const { container } = render(
      <table>
        <tbody>
          <AppearanceRows entity={member} />
        </tbody>
      </table>,
    );
    expect(container.querySelector('tbody')?.childElementCount).toBe(0);
  });
});
