// DOM side of the CAD navigation (UI only): which button does what, the orbit pivot dot, and the click a drag must not turn into.

import type * as THREE from 'three';

export type GestureKind = 'orbit' | 'pan' | 'look';

/** A press moves the view only once dragged this far: a shaky click still selects. */
export const DRAG_SLOP_PIXELS = 4;

const PIVOT_MARKER_STYLE =
  'position:fixed;width:10px;height:10px;margin:-7px 0 0 -7px;border-radius:50%;border:2px solid #fff;' +
  'background:#2563eb;box-shadow:0 0 0 1px rgba(0,0,0,.35);pointer-events:none;z-index:20';

/** Left drag orbits (shift: pans), middle drag pans (shift: orbits), right drag looks around in first person (shift: pans). */
export function gestureOf(button: number, shiftKey: boolean): GestureKind | null {
  if (button === 0) return shiftKey ? 'pan' : 'orbit';
  if (button === 1) return shiftKey ? 'orbit' : 'pan';
  if (button === 2) return shiftKey ? 'pan' : 'look';
  return null;
}

/** The dot the view turns about, at client (`x`, `y`), shown for as long as the orbit lasts. */
export function showPivotMarker(ownerDocument: Document, x: number, y: number): HTMLDivElement {
  const marker = ownerDocument.createElement('div');
  marker.setAttribute('aria-hidden', 'true');
  marker.className = 'orbit-pivot-marker';
  marker.style.cssText = `${PIVOT_MARKER_STYLE};left:${x}px;top:${y}px`;
  ownerDocument.body.appendChild(marker);
  return marker;
}

/** Swallows the click the browser sends right after a drag's pointerup (it would select or deselect what is under it). */
export function swallowNextClick(view: Window): void {
  const swallow = (event: MouseEvent): void => {
    event.stopPropagation();
    event.preventDefault();
  };
  view.addEventListener('click', swallow, { capture: true, once: true });
  view.setTimeout(() => view.removeEventListener('click', swallow, { capture: true }), 0);
}

function isDrawnMaterial(material: THREE.Material | THREE.Material[]): boolean {
  const drawn = (m: THREE.Material): boolean => m.visible && m.colorWrite && !(m.transparent && m.opacity === 0);
  return Array.isArray(material) ? material.some(drawn) : drawn(material);
}

/**
 * True for a hit on drawn model geometry. Not for lines / points, hidden objects, editing helpers (gizmos, previews: `captureExclude`)
 * or pick proxies (the invisible volumes of light and camera glyphs, which are screen-sized and so kilometres wide from afar).
 */
export function isModelSurface(hit: THREE.Intersection): boolean {
  const mesh = hit.object as THREE.Mesh;
  if (mesh.isMesh !== true || !isDrawnMaterial(mesh.material)) return false;
  for (let node: THREE.Object3D | null = mesh; node !== null; node = node.parent) {
    if (!node.visible || node.userData['captureExclude'] === true) return false;
  }
  return true;
}
