// Builds a tile file in the RV1 §5d wire format for tests.

export function tileBytes(vertices: number[][], triangles: number[][], rgb: number[][]): ArrayBuffer {
  const buffer = new ArrayBuffer(16 + vertices.length * 12 + triangles.length * 12 + rgb.length * 3);
  const view = new DataView(buffer);
  view.setUint32(0, 0x4c4c4d54, false);
  view.setUint32(4, 1, true);
  view.setUint32(8, vertices.length, true);
  view.setUint32(12, triangles.length, true);
  let at = 16;
  for (const v of vertices.flat()) {
    view.setFloat32(at, v, true);
    at += 4;
  }
  for (const i of triangles.flat()) {
    view.setUint32(at, i, true);
    at += 4;
  }
  for (const c of rgb.flat()) view.setUint8(at++, c);
  return buffer;
}
