import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { getCommand } from '@core/commands/registry';
import { useStore } from '@ui/store';
import { CommandParamForm } from '@ui/components/commandPalette/CommandParamForm';
import { allPaletteItems } from '@ui/components/commandPalette/paletteItems';
import { resetStore } from '../helpers/componentEntities';
import { localDispatch } from '../helpers/storeTestHelpers';

describe('scatter_on_surface in the command palette', () => {
  beforeEach(resetStore);

  it('is a palette command in the assembly group', () => {
    const item = allPaletteItems().find((entry) => entry.id.includes('scatter_on_surface'));
    expect(item).toBeDefined();
  });

  it('fills the surfaces from the selection, offers the components and submits seed + count', () => {
    const ground = localDispatch('add_box', { size: [10, 10, 1] }).affected[0] as string;
    const tree = localDispatch('add_box', { size: [1, 1, 2] }).affected[0] as string;
    localDispatch('create_component', { name: 'Tree', entityIds: [tree] });
    const componentId = Object.keys(useStore.getState().document.components)[0] as string;
    useStore.getState().select([ground]);
    const command = getCommand('scatter_on_surface');
    if (command === undefined) throw new Error('scatter_on_surface is not registered');
    const onSubmit = vi.fn();
    const { container } = render(<CommandParamForm command={command} onBack={() => undefined} onSubmit={onSubmit} />);
    expect((screen.getByLabelText(/Surface ids/) as HTMLInputElement).value).toBe(ground);
    const componentField = screen.getByLabelText(/Component id/) as HTMLInputElement;
    expect(
      container.querySelector(`datalist#${CSS.escape(componentField.getAttribute('list') ?? 'none')} option`)?.getAttribute('value'),
    ).toBe(componentId);
    fireEvent.change(componentField, { target: { value: componentId } });
    fireEvent.change(screen.getByLabelText(/^Seed/), { target: { value: '7' } });
    fireEvent.change(screen.getByLabelText(/^Count/), { target: { value: '25' } });
    fireEvent.click(screen.getByRole('button', { name: /Run/ }));
    expect(onSubmit).toHaveBeenCalledWith({ surfaceIds: [ground], componentId, seed: 7, count: 25 });
  });
});
