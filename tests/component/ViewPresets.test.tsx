import { describe, it, expect, beforeEach, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import * as THREE from 'three';
import { useStore } from '@ui/store';
import { createEmptyDocument } from '@core/model/types';
import { localDispatch } from '../helpers/storeTestHelpers';

const fake = vi.hoisted(() => ({
  camera: null as unknown,
  controls: null as unknown,
  invalidate: (): void => undefined,
  get: () => ({ size: { width: 800, height: 600 } }),
}));

vi.mock('@react-three/fiber', () => ({ useThree: () => fake }));

import { CameraBridge } from '@ui/viewport/3d/cameraBridge';
import { ViewPresetsOverlay } from '@ui/viewport/3d/ViewPresets';

describe('view presets', () => {
  const camera = new THREE.PerspectiveCamera();
  const orbit = { target: new THREE.Vector3(), update: (): void => undefined };

  beforeEach(() => {
    fake.camera = camera;
    fake.controls = orbit;
    camera.position.set(0, 0, 0);
    orbit.target.set(0, 0, 0);
    useStore.setState({ document: createEmptyDocument(), renderOrigin: [0, 0, 0] });
  });
  function mount(): void {
    render(
      <>
        <CameraBridge />
        <ViewPresetsOverlay />
      </>,
    );
  }
  it('Fit frames the exploded positions while an exploded view is shown', () => {
    localDispatch('add_box', { size: [2, 2, 2], position: [0, 0, 0] });
    localDispatch('add_box', { size: [2, 2, 2], position: [40, 0, 0] });
    mount();
    fireEvent.click(screen.getByLabelText('Fit all into view'));
    const assembledDistance = camera.position.distanceTo(orbit.target);
    localDispatch('auto_explode', { factor: 3 });
    fireEvent.click(screen.getByLabelText('Fit all into view'));
    expect(orbit.target.x).toBeCloseTo(20, 6);
    expect(camera.position.distanceTo(orbit.target)).toBeGreaterThan(assembledDistance * 2);
  });

  it('keeps origin / distance 10 for an empty scene', () => {
    mount();
    fireEvent.click(screen.getByRole('button', { name: 'Top view' }));
    expect(camera.position.distanceTo(orbit.target)).toBeCloseTo(10);
  });
  it('frames a large model: target at its centre, distance scaled to its size', () => {
    localDispatch('add_box', { size: [4000, 4000, 4000], position: [10000, 0, 0] });
    mount();
    fireEvent.click(screen.getByRole('button', { name: 'Front view' }));
    expect(orbit.target.x).toBeCloseTo(10000);
    expect(camera.position.distanceTo(orbit.target)).toBeGreaterThan(4000);
  });
});
