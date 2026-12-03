/** Memory probe of the plant-scale load (S3P-PRJ-09): heap per object after deserializeDocument and what dominates it. Reports only; run with LLULL_PERF_HEAP_MB set. */
import { describe, it } from 'vitest';
import { deserializeDocument, serializeDocument } from '@core/commands/persistence/serialization';
import { scalePlant } from './plantScaleFixture';

const OBJECTS = Number(process.env['LLULL_SCALE_OBJECTS'] ?? 100_000);
const gcNow = (): void => (globalThis as { gc?: () => void }).gc?.();
const heapMb = (): number => {
  gcNow();
  gcNow();
  return process.memoryUsage().heapUsed / 1e6;
};
const sizeOf = (value: unknown): number => JSON.stringify(value)?.length ?? 0;

describe('memory probe', () => {
  it('measures heap per object', () => {
    const before = heapMb();
    const saved = serializeDocument(scalePlant(OBJECTS));
    const afterSave = heapMb();
    console.warn(
      `[mem ${OBJECTS}] saved ${(saved.length / 1e6).toFixed(0)} MB; heap held after build+save ${(afterSave - before).toFixed(0)} MB`,
    );
    const base = heapMb();
    const doc = deserializeDocument(saved);
    const after = heapMb();
    console.warn(
      `[mem ${OBJECTS}] loaded document holds ${(after - base).toFixed(0)} MB = ${(((after - base) * 1e6) / OBJECTS).toFixed(0)} bytes / object`,
    );
    const record = doc as unknown as Record<string, unknown>;
    const parts = Object.entries(record)
      .map(([key, value]) => [key, sizeOf(value)] as const)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 8);
    console.warn(`[mem ${OBJECTS}] top-level JSON size: ${parts.map(([key, size]) => `${key} ${(size / 1e6).toFixed(1)} MB`).join(', ')}`);
    console.warn(
      `[mem ${OBJECTS}] entities ${Object.keys(doc.entities).length}, order ${doc.order.length}, building elements ${Object.keys(doc.building?.elements ?? {}).length}`,
    );
    const kinds = new Map<string, { n: number; bytes: number; positions: number; indices: number }>();
    for (const [id, entity] of Object.entries(doc.entities)) {
      const mesh = (entity as { mesh?: { positions: number[]; indices: number[] } }).mesh;
      const key =
        id.split(/[-:/]/, 1)[0] +
        (id.includes('/') ? '/' + id.split('/').pop()?.replace(/\d+/g, '#') : id.includes(':') ? ':' + id.split(':').pop() : '');
      const row = kinds.get(key) ?? { n: 0, bytes: 0, positions: 0, indices: 0 };
      row.n += 1;
      row.bytes += sizeOf(entity);
      row.positions += mesh?.positions.length ?? 0;
      row.indices += mesh?.indices.length ?? 0;
      kinds.set(key, row);
    }
    for (const [key, row] of [...kinds].slice(0, 12))
      console.warn(
        `[mem ${OBJECTS}] entity group ${key}: n ${row.n}, json ${(row.bytes / row.n).toFixed(0)} B, positions ${(row.positions / row.n).toFixed(0)}, indices ${(row.indices / row.n).toFixed(0)}`,
      );
    const sample = Object.values(doc.entities)[0] as unknown as Record<string, unknown>;
    console.warn(`[mem ${OBJECTS}] first entity keys: ${Object.keys(sample).join(',')}; json ${sizeOf(sample)} bytes`);
  });
});
