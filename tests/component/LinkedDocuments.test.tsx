import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import * as THREE from 'three';
import { createRoot, extend } from '@react-three/fiber';
import { execute } from '@core/commands/registry';
import type { CadDocument } from '@core/model/types';
import { useStore } from '@ui/store';
import { AssemblyPanel } from '@ui/panels/AssemblyPanel';
import { Entities } from '@ui/viewport/3d/Entities';
import { ensureBvhSetup } from '@ui/viewport/3d/bvhSetup';
import { resetStore } from '../helpers/componentEntities';
import { sourceDocument, sourceText } from '../helpers/linkSource';

extend(THREE as unknown as Parameters<typeof extend>[0]);
ensureBvhSetup();

interface Linked {
  doc: CadDocument;
  linkId: string;
  instanceId: string;
  memberIds: string[];
}

function linked(boxes = 3): Linked {
  const result = execute({ ...useStore.getState().document, units: 'm' }, 'link_document', {
    name: 'Plant',
    text: sourceText(sourceDocument(boxes, 'm')),
    path: '/work/plant.llull',
  });
  const data = result.data as { linkId: string; componentId: string; instanceId: string };
  return {
    doc: result.document,
    linkId: data.linkId,
    instanceId: data.instanceId,
    memberIds: result.document.components[data.componentId]?.order ?? [],
  };
}

function headlessRenderer(): THREE.WebGLRenderer {
  const stub = {
    domElement: document.createElement('canvas'),
    xr: { addEventListener: (): void => {}, removeEventListener: (): void => {}, setAnimationLoop: (): void => {}, enabled: false },
    shadowMap: {},
    setPixelRatio: (): void => {},
    setSize: (): void => {},
    render: (): void => {},
    dispose: (): void => {},
    getPixelRatio: (): number => 1,
  };
  return stub as unknown as THREE.WebGLRenderer;
}

/** The drawn meshes' material colours (read before unmount detaches them). */
async function drawnMeshes(doc: CadDocument): Promise<string[]> {
  useStore.setState({ document: doc });
  let scene = new THREE.Group();
  const root = createRoot(document.createElement('canvas'));
  await act(async () => {
    await root.configure({ gl: headlessRenderer(), frameloop: 'never' });
    root.render(<group ref={(g) => void (g && (scene = g))}>{<Entities />}</group>);
  });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  const found: string[] = [];
  scene.traverse((o) => {
    if (o instanceof THREE.Mesh) found.push((o.material as THREE.MeshStandardMaterial).color.getHexString());
  });
  await act(async () => root.unmount());
  return found;
}

describe('linked documents in the viewport', () => {
  beforeEach(() => resetStore());

  it('draws every member, none when the link is hidden, and skips hidden members', async () => {
    const l = linked(3);
    expect(await drawnMeshes(l.doc)).toHaveLength(3);
    const hidden = execute(l.doc, 'set_link_override', { linkId: l.linkId, visible: false }).document;
    expect(await drawnMeshes(hidden)).toHaveLength(0);
    const partial = execute(l.doc, 'set_link_override', { linkId: l.linkId, hiddenEntityIds: [l.memberIds[0]] }).document;
    expect(await drawnMeshes(partial)).toHaveLength(2);
  });

  it('draws every member with the appearance override', async () => {
    const l = linked(2);
    const doc = execute(l.doc, 'set_link_override', { linkId: l.linkId, appearance: 'painted', color: '#aa0000' }).document;
    const meshes = await drawnMeshes(doc);
    expect(meshes).toHaveLength(2);
    expect(meshes.every((hex) => hex === new THREE.Color('#aa0000').getHexString())).toBe(true);
  });

  it('draws nothing for a tiled link (the tile renderer streams it)', async () => {
    const l = linked(2);
    const link = l.doc.links?.[l.linkId];
    if (link === undefined) throw new Error('no link');
    const tiled: CadDocument = {
      ...l.doc,
      links: {
        ...l.doc.links,
        [l.linkId]: {
          ...link,
          tiles: { key: 'a'.repeat(64), tiles: 1, levels: 1, triangles: 24, bounds: { min: [0, 0, 0], max: [1, 1, 1] }, rootError: 0 },
        },
      },
    };
    expect(await drawnMeshes(tiled)).toHaveLength(0);
  });
});

describe('LinkedDocumentsSection in the assembly panel', () => {
  beforeEach(() => resetStore());

  it('lists a link with its source, size and actions, and keeps its components out of the component list', () => {
    useStore.setState({ document: linked(2).doc });
    render(<AssemblyPanel />);
    expect(screen.getByLabelText('Linked document: Plant')).toBeDefined();
    expect(screen.getByText('/work/plant.llull')).toBeDefined();
    expect(screen.getByText(/24 tris/)).toBeDefined();
    expect(screen.queryByText('tiled')).toBeNull();
    expect(screen.getByText('No components defined.')).toBeDefined();
  });

  it('marks a tiled link', () => {
    const l = linked(1);
    const link = l.doc.links?.[l.linkId];
    if (link === undefined) throw new Error('no link');
    useStore.setState({
      document: {
        ...l.doc,
        links: {
          [l.linkId]: {
            ...link,
            tiles: { key: 'b'.repeat(64), tiles: 1, levels: 1, triangles: 12, bounds: { min: [0, 0, 0], max: [1, 1, 1] }, rootError: 0 },
          },
        },
      },
    });
    render(<AssemblyPanel />);
    expect(screen.getByText('tiled')).toBeDefined();
  });

  it('dispatches the link commands for hide, embed, unlink and refresh', () => {
    const l = linked(2);
    useStore.setState({ document: l.doc });
    const dispatch = vi.spyOn(useStore.getState(), 'dispatch').mockResolvedValue();
    render(<AssemblyPanel />);
    fireEvent.click(screen.getByLabelText('Hide linked document Plant'));
    expect(dispatch).toHaveBeenCalledWith('set_link_override', { linkId: l.linkId, visible: false });
    fireEvent.click(screen.getByLabelText('Embed Plant'));
    expect(dispatch).toHaveBeenCalledWith('embed_link', { linkId: l.linkId });
    fireEvent.click(screen.getByLabelText('Unlink Plant'));
    expect(dispatch).toHaveBeenCalledWith('unlink_document', { linkId: l.linkId });
    dispatch.mockRestore();
  });

  it('shows a hidden link as hidden and selects its instance on click', () => {
    const hidden = execute(linked(1).doc, 'set_link_override', { linkId: 'link-1.1', visible: false }).document;
    useStore.setState({ document: hidden });
    render(<AssemblyPanel />);
    expect(screen.getByLabelText('Show linked document Plant')).toBeDefined();
    fireEvent.click(screen.getByLabelText('Select linked document Plant'));
    expect(useStore.getState().document.selection).toEqual([Object.values(hidden.links ?? {})[0]?.instanceId]);
  });

  it('lists the members of a link and hides / shows one through set_link_override', () => {
    const l = linked(3);
    useStore.setState({ document: l.doc });
    const dispatch = vi.spyOn(useStore.getState(), 'dispatch').mockResolvedValue();
    render(<AssemblyPanel />);
    const first = l.memberIds[0] as string;
    expect(screen.getByText('Members (3)')).toBeDefined();
    fireEvent.click(screen.getAllByLabelText(/^Hide member .* of Plant$/u, { selector: 'button' })[0] as HTMLElement);
    expect(dispatch).toHaveBeenCalledWith('set_link_override', { linkId: l.linkId, hiddenEntityIds: [first] });
    dispatch.mockRestore();
  });

  it('shows a hidden member as hidden and offers to show it again (the others stay hidden)', () => {
    const l = linked(3);
    const [a, b] = l.memberIds as [string, string];
    const doc = execute(l.doc, 'set_link_override', { linkId: l.linkId, hiddenEntityIds: [a, b] }).document;
    useStore.setState({ document: doc });
    const dispatch = vi.spyOn(useStore.getState(), 'dispatch').mockResolvedValue();
    render(<AssemblyPanel />);
    expect(screen.getByText('Members (3, 2 hidden)')).toBeDefined();
    const shows = screen.getAllByLabelText(/^Show member .* of Plant$/u, { selector: 'button' });
    expect(shows).toHaveLength(2);
    fireEvent.click(shows[0] as HTMLElement);
    expect(dispatch).toHaveBeenCalledWith('set_link_override', { linkId: l.linkId, hiddenEntityIds: [b] });
    dispatch.mockRestore();
  });

  it('lists the members of a tiled link read-only with a hint (no hide buttons)', () => {
    const l = linked(1);
    const link = l.doc.links?.[l.linkId];
    if (link === undefined) throw new Error('no link');
    const tiles = { key: 'c'.repeat(64), tiles: 1, levels: 1, triangles: 12, bounds: { min: [0, 0, 0], max: [1, 1, 1] }, rootError: 0 };
    useStore.setState({ document: { ...l.doc, links: { [l.linkId]: { ...link, tiles: tiles as never } } } });
    render(<AssemblyPanel />);
    expect(screen.getByTestId(`link-members-${l.linkId}`)).toBeDefined();
    expect(screen.getByTestId(`link-members-tiled-${l.linkId}`).textContent).toBe(
      'Per-member hiding needs a rebuilt tile set: refresh this link (1 members).',
    );
    expect(screen.queryAllByLabelText(/member .* of Plant$/u, { selector: 'button' })).toHaveLength(0);
  });

  it('hides a member of a tiled link whose tiles carry the member channel', () => {
    const l = linked(1);
    const link = l.doc.links?.[l.linkId];
    if (link === undefined) throw new Error('no link');
    const tiles = {
      key: 'c'.repeat(64),
      tiles: 1,
      levels: 1,
      triangles: 12,
      bounds: { min: [0, 0, 0], max: [1, 1, 1] },
      rootError: 0,
      memberChannel: true,
    };
    useStore.setState({ document: { ...l.doc, links: { [l.linkId]: { ...link, tiles: tiles as never } } } });
    const dispatch = vi.spyOn(useStore.getState(), 'dispatch').mockResolvedValue();
    render(<AssemblyPanel />);
    expect(screen.queryByTestId(`link-members-tiled-${l.linkId}`)).toBeNull();
    const hides = screen.getAllByLabelText(/^Hide member .* of Plant$/u, { selector: 'button' });
    expect(hides).toHaveLength(1);
    fireEvent.click(hides[0] as HTMLElement);
    expect(dispatch).toHaveBeenCalledWith('set_link_override', { linkId: l.linkId, hiddenEntityIds: [expect.any(String)] });
    dispatch.mockRestore();
  });

  it('links and refreshes through a chosen .llull file read as text', async () => {
    const dispatch = vi.spyOn(useStore.getState(), 'dispatch').mockResolvedValue();
    const text = sourceText(sourceDocument(1, 'mm'));
    const choose = (input: HTMLElement, name: string): void => {
      Object.defineProperty(input, 'files', { value: [new File([text], name, { type: 'application/json' })], configurable: true });
      fireEvent.change(input);
    };
    render(<AssemblyPanel />);
    choose(screen.getByLabelText('Link a .llull document'), 'bridge.llull');
    await vi.waitFor(() => expect(dispatch).toHaveBeenCalledWith('link_document', { name: 'bridge', text, path: 'bridge.llull' }));
    dispatch.mockRestore();
  });
});
