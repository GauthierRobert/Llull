import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { FastenersPanel } from '@ui/panels/fasteners/FastenersPanel';
import { useStore } from '@ui/store';
import { createManifoldKernel } from '@kernel-manifold/manifoldKernel';
import type { GeometryKernel } from '@core/geometry/kernel';
import type { CadDocument } from '@core/model/types';
import { resetStore } from '../helpers/componentEntities';
import { liveSnapshot, localDispatch, spyDispatch } from '../helpers/storeTestHelpers';
import { ctxWith, docWith, inchDocument, ok } from '../unit/aero/fasteners/fixtures';

let kernel: GeometryKernel;
beforeAll(async () => {
  kernel = await createManifoldKernel();
});
beforeEach(() => resetStore());

function show(doc: CadDocument): void {
  useStore.getState().hydrateLiveDocument(liveSnapshot(doc));
}

function withStack(): CadDocument {
  const plates = ok(docWith(undefined, inchDocument()), 'add_box', { size: [2, 1, 0.25], anchor: 'min', position: [0, 0, 0] });
  const doc = plates.document;
  const stacked = ok(
    doc,
    'insert_fastener_stack',
    { family: 'NAS6203-6220', diameterDash: '3', stackIds: [plates.affected[0]], axisPoint: [1, 0.5, 0], nut: 'MS21042', holeMode: 'none' },
    ctxWith(kernel),
  );
  return stacked.document;
}

describe('FastenersPanel', () => {
  it('is never a dead end: Insert brings the ISO metric set, and a file can be opened', () => {
    useStore.setState({ liveStatus: 'disconnected' });
    render(<FastenersPanel />);
    expect(screen.getByLabelText('Fastener catalogue file to import')).toHaveAttribute('type', 'file');
    fireEvent.click(screen.getByTestId('fastener-insert-open'));
    expect(screen.getByTestId('fastener-family')).toHaveValue('ISO4017');
    fireEvent.change(screen.getByTestId('fastener-size'), { target: { value: '8' } });
    fireEvent.change(screen.getByTestId('fastener-stack'), { target: { value: '20' } });
    expect(screen.getByTestId('fastener-preview-pn')).toHaveTextContent('ISO4017-M8x35');
    expect(screen.getByTestId('fastener-preview')).toHaveTextContent('length 35 mm');
  });

  it('answers which bolt for a load, then opens the dialog on that size', () => {
    useStore.setState({ liveStatus: 'disconnected' });
    render(<FastenersPanel />);
    expect(screen.queryByTestId('bolt-answer')).toBeNull();
    fireEvent.change(screen.getByTestId('bolt-pull'), { target: { value: '5000' } });
    expect(screen.getByTestId('bolt-answer')).toHaveTextContent(/M8, class 8\.8.*Tighten to 25 N·m/);
    fireEvent.click(screen.getByRole('button', { name: 'Insert M8…' }));
    expect(screen.getByTestId('fastener-size')).toHaveValue('8');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    fireEvent.change(screen.getByTestId('bolt-pull'), { target: { value: '5000000' } });
    expect(screen.getByTestId('bolt-answer')).toHaveTextContent(/No bolt up to M24/);
  });

  it('starts on the selected plates: position and direction are filled in', () => {
    useStore.setState({ liveStatus: 'disconnected' });
    localDispatch('add_box', { size: [40, 40, 8], anchor: 'min', position: [0, 0, 0] });
    localDispatch('add_box', { size: [40, 40, 12], anchor: 'min', position: [10, 0, 8] });
    const { document } = useStore.getState();
    useStore.setState({ document: { ...document, selection: [...document.order] } });
    render(<FastenersPanel />);
    fireEvent.click(screen.getByTestId('fastener-insert-open'));
    expect(screen.getByTestId('fastener-axis-point')).toHaveValue('25, 20, 8');
    fireEvent.change(screen.getByTestId('fastener-size'), { target: { value: '8' } });
    expect(screen.getByTestId('fastener-preview-pn')).toHaveTextContent('ISO4017-M8x35');
    expect(screen.getByTestId('fastener-confirm')).toBeEnabled();
  });

  it('lists catalogue families with their licence badge', () => {
    show(docWith(undefined, inchDocument()));
    render(<FastenersPanel />);
    const families = screen.getByTestId('fastener-families');
    expect(within(families).getByTestId('family-NAS6203-6220')).toHaveTextContent('NAS6203-6220');
    expect(within(families).getAllByText(/./).length).toBeGreaterThan(3);
  });

  it('previews select_fastener live and only inserts on confirm', () => {
    show(docWith(undefined, inchDocument()));
    const dispatch = spyDispatch();
    render(<FastenersPanel />);
    fireEvent.click(screen.getByTestId('fastener-insert-open'));
    expect(screen.getByTestId('fastener-preview-empty')).toBeInTheDocument();
    fireEvent.change(screen.getByTestId('fastener-family'), { target: { value: 'MS20470' } });
    fireEvent.change(screen.getByTestId('fastener-stack'), { target: { value: '0.2' } });
    const preview = screen.getByTestId('fastener-preview');
    expect(preview).toHaveAttribute('data-ok', 'true');
    expect(screen.getByTestId('fastener-preview-pn')).toHaveTextContent('MS20470');
    expect(dispatch).not.toHaveBeenCalled();
    expect(screen.getByTestId('fastener-confirm')).toBeDisabled();
    fireEvent.change(screen.getByTestId('fastener-axis-point'), { target: { value: '1, 0.5, 0' } });
    fireEvent.click(screen.getByTestId('fastener-confirm'));
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(dispatch.mock.calls[0]?.[0]).toBe('insert_fastener_stack');
    expect(dispatch.mock.calls[0]?.[1]).toMatchObject({
      family: 'MS20470',
      stack: { value: 0.2, unit: 'in' },
      axisPoint: [1, 0.5, 0],
      holeMode: 'cut_close_tolerance',
    });
    expect(screen.queryByTestId('fastener-confirm')).toBeNull();
  });

  it('shows the refusal reasons of an out-of-range stack and keeps Insert disabled', () => {
    show(docWith(undefined, inchDocument()));
    render(<FastenersPanel />);
    fireEvent.click(screen.getByTestId('fastener-insert-open'));
    fireEvent.change(screen.getByTestId('fastener-family'), { target: { value: 'NAS6203-6220' } });
    fireEvent.change(screen.getByTestId('fastener-stack'), { target: { value: '9' } });
    fireEvent.change(screen.getByTestId('fastener-axis-point'), { target: { value: '0, 0, 0' } });
    expect(screen.getByTestId('fastener-preview')).toHaveAttribute('data-ok', 'false');
    expect(screen.getByTestId('fastener-preview-reasons')).toHaveTextContent(/largest in the catalogue/);
    expect(screen.getByTestId('fastener-confirm')).toBeDisabled();
  });

  it('shows placed stacks, deletes through a command, and the BOM standard-parts section', () => {
    show(withStack());
    const dispatch = spyDispatch();
    render(<FastenersPanel />);
    const stacks = screen.getByTestId('fastener-stacks');
    const stackId = Object.keys(useStore.getState().document.fasteners?.stacks ?? {})[0] ?? '';
    expect(within(stacks).getByTestId(`stack-${stackId}`)).toHaveTextContent('NAS6203');
    fireEvent.click(screen.getByTestId('bom-run'));
    expect(screen.getByTestId('bom-standard')).toHaveTextContent('NAS6203');
    expect(screen.getByTestId('bom-no-materials')).toBeInTheDocument();
    expect(screen.getByTestId('bom-total-mass')).toHaveTextContent(/^Total mass [\d.]+ kg/);
    fireEvent.click(screen.getByLabelText(`Delete stack ${stackId}`));
    expect(dispatch).toHaveBeenCalledWith('delete_fastener_stack', { stackIds: [stackId] });
    fireEvent.click(screen.getByTestId('layout-run'));
    expect(screen.getByTestId('layout-status')).toHaveTextContent('Layout:');
  });
});
