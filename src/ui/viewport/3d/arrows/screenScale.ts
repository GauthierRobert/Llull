// Constant on-screen size: the world length covered by one CSS pixel where a handle sits. Pure; used by every arrow and handle.

export interface PixelCamera {
  /** Perspective: vertical field of view in degrees. Null for an orthographic camera. */
  readonly fov: number | null;
  /** Orthographic: world height of the frustum at zoom 1. Ignored for perspective. */
  readonly orthoHeight: number;
  readonly zoom: number;
}

/** World units per pixel at `depth` (distance along the view direction) in a viewport `heightPx` tall. @pure */
export function worldPerPixel(camera: PixelCamera, depth: number, heightPx: number): number {
  if (heightPx <= 0) return 0;
  const zoom = camera.zoom > 0 ? camera.zoom : 1;
  if (camera.fov === null) return camera.orthoHeight / zoom / heightPx;
  return (2 * Math.abs(depth) * Math.tan((camera.fov * Math.PI) / 360)) / zoom / heightPx;
}
