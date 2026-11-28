/** Hostile-input table: the backend's readers of native job outputs (`llull-compute` writes them, the host must not trust them). */
import { parseDracoOutput } from '@server/native/meshCodecPort';
import { asBytes, orRefusal, type HostileReader } from './types';

/** `draco-<i>.bin` layout (RV1 §5d): counts, u32 indices, then per attribute name / components / vertex count / f32 values. */
function dracoOutput(
  indices: readonly number[],
  attributes: ReadonlyArray<{ name: string; components: number; values: number[] }>,
): Uint8Array {
  const words: Buffer[] = [];
  const u32 = (value: number): void => {
    const word = Buffer.alloc(4);
    word.writeUInt32LE(value >>> 0);
    words.push(word);
  };
  u32(indices.length);
  u32(attributes.length);
  indices.forEach(u32);
  for (const attribute of attributes) {
    const name = Buffer.from(attribute.name, 'utf8');
    u32(name.length);
    words.push(name);
    u32(attribute.components);
    u32(attribute.values.length / attribute.components);
    const values = Buffer.alloc(attribute.values.length * 4);
    attribute.values.forEach((value, k) => values.writeFloatLE(value, k * 4));
    words.push(values);
  }
  return new Uint8Array(Buffer.concat(words));
}

/** `records` triangles: 3 indices and 3 POSITION vertices each. */
const triangles = (records: number): Uint8Array =>
  dracoOutput(
    Array.from({ length: 3 * records }, (_, k) => k),
    [{ name: 'POSITION', components: 3, values: Array.from({ length: 9 * records }, (_, k) => k % 7) }],
  );

const asBuffer = (input: Uint8Array): Buffer => Buffer.from(input.buffer, input.byteOffset, input.byteLength);

export const NATIVE_OUTPUT_READERS: readonly HostileReader[] = [
  {
    name: 'native: parseDracoOutput (llull-compute meshcodec draco-<i>.bin)',
    covers: ['../server/src/native/meshCodecPort.ts:parseDracoOutput'],
    input: 'bytes',
    build: triangles,
    read: (input) => orRefusal(() => parseDracoOutput(asBuffer(asBytes(input)))),
    accepts: (result) => typeof result === 'object' && result !== null && 'indices' in result && 'attributes' in result,
    extra: [
      { name: 'index count past the end of the file', input: () => dracoOutput([], []).fill(0xff, 0, 4) },
      { name: 'attribute count of 2^32 - 1 with no attributes', input: () => dracoOutput([0, 1, 2], []).fill(0xff, 4, 8) },
      {
        name: 'components x vertexCount overflowing 2^32',
        input: () => {
          const bytes = triangles(1);
          const view = new DataView(bytes.buffer, bytes.byteOffset);
          const at = 8 + 3 * 4 + 4 + 'POSITION'.length;
          view.setUint32(at, 0xffffffff, true);
          view.setUint32(at + 4, 0xffffffff, true);
          return bytes;
        },
      },
      { name: 'name length of 2^32 - 1', input: () => dracoOutput([], [{ name: 'P', components: 1, values: [0] }]).fill(0xff, 8, 12) },
      { name: 'one trailing byte', input: () => new Uint8Array([...triangles(2), 0]) },
      {
        name: 'many empty attributes named __proto__ / constructor',
        input: () =>
          dracoOutput(
            [],
            Array.from({ length: 2000 }, (_, k) => ({ name: k % 2 === 0 ? '__proto__' : 'constructor', components: 1, values: [k] })),
          ),
      },
      {
        name: 'NaN and infinite vertex values',
        input: () => dracoOutput([0], [{ name: 'POSITION', components: 3, values: [NaN, Infinity, -Infinity] }]),
      },
    ],
  },
];
