/**
 * The stored flow surface of a solve (12 CFD M3b, `LLSG`): the solver's `surface.bin` (`LLSF`: per-triangle fields, in the order of `surface.stl`)
 * joined with the triangles of `surface.stl` (case frame) moved to world metres, so a viewer needs nothing else to colour the body. Pure: bytes in,
 * bytes out; the host stores the file and tags it with the result it belongs to. Layout: `LLSG`, u32 version 1, u32 triangles, u32 fields, f32 x 9 x
 * triangles (world metres), then per field a 16-byte ASCII name and f32 x triangles. Decoder: `parseSurfaceFile` (`resultFiles.ts`).
 */

import type { Vec3 } from '@core/model/types';
import type { CaseFrame } from './frame';
import { MAX_SURFACE_FIELDS, MAX_SURFACE_TRIANGLES, SURFACE_HEADER_BYTES, SURFACE_NAME_BYTES } from './resultFiles';

const STL_HEADER_BYTES = 84;
const STL_TRIANGLE_BYTES = 50;

const hasMagic = (bytes: Uint8Array, text: string): boolean => [...text].every((char, k) => bytes[k] === char.charCodeAt(0));

/** The frame is orthonormal: a case-frame point is its coordinates along x, y, z, so the world point is their sum. */
const toWorld = (frame: CaseFrame, [x, y, z]: Vec3): Vec3 => [
  x * frame.x[0] + y * frame.y[0] + z * frame.z[0],
  x * frame.x[1] + y * frame.y[1] + z * frame.z[1],
  x * frame.x[2] + y * frame.y[2] + z * frame.z[2],
];

/**
 * The `LLSG` bytes of a solve's surface, or what is wrong with its inputs (every count is checked against the byte lengths before it sizes anything).
 * @failure not a binary STL / not an LLSF, different triangle counts, too many triangles or fields, a non-finite vertex -> a message
 */
export function buildSurfaceFile(stl: Uint8Array, frame: CaseFrame, fields: Uint8Array): Uint8Array | string {
  if (stl.length < STL_HEADER_BYTES) return 'surface.stl is too short.';
  const stlView = new DataView(stl.buffer, stl.byteOffset, stl.byteLength);
  const triangles = stlView.getUint32(80, true);
  if (triangles < 1 || triangles > MAX_SURFACE_TRIANGLES || stl.length !== STL_HEADER_BYTES + STL_TRIANGLE_BYTES * triangles)
    return `surface.stl declares ${triangles} triangles and holds ${stl.length} bytes: not a usable binary STL.`;
  if (fields.length < 16 || !hasMagic(fields, 'LLSF')) return 'surface.bin is not an LLSF file.';
  const fieldView = new DataView(fields.buffer, fields.byteOffset, fields.byteLength);
  const [fieldTriangles, fieldCount] = [fieldView.getUint32(8, true), fieldView.getUint32(12, true)];
  if (fieldView.getUint32(4, true) !== 1 || fieldTriangles !== triangles || fieldCount > MAX_SURFACE_FIELDS)
    return `surface.bin (${fieldTriangles} triangles, ${fieldCount} fields) does not match surface.stl (${triangles} triangles).`;
  const perField = SURFACE_NAME_BYTES + 4 * triangles;
  if (fields.length !== 16 + fieldCount * perField) return 'surface.bin has the wrong length.';

  const out = new Uint8Array(SURFACE_HEADER_BYTES + 36 * triangles + fieldCount * perField);
  const view = new DataView(out.buffer);
  out.set(
    [...'LLSG'].map((char) => char.charCodeAt(0)),
    0,
  );
  view.setUint32(4, 1, true);
  view.setUint32(8, triangles, true);
  view.setUint32(12, fieldCount, true);
  for (let t = 0; t < triangles; t += 1) {
    for (let k = 0; k < 3; k += 1) {
      const at = STL_HEADER_BYTES + STL_TRIANGLE_BYTES * t + 12 + 12 * k;
      const local: Vec3 = [stlView.getFloat32(at, true), stlView.getFloat32(at + 4, true), stlView.getFloat32(at + 8, true)];
      if (!local.every(Number.isFinite)) return `surface.stl holds a non-finite vertex (triangle ${t}).`;
      toWorld(frame, local).forEach((value, axis) => view.setFloat32(SURFACE_HEADER_BYTES + 4 * (9 * t + 3 * k + axis), value, true));
    }
  }
  out.set(fields.subarray(16), SURFACE_HEADER_BYTES + 36 * triangles);
  return out;
}
