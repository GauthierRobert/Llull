/**
 * ASC M5 Left (3), TR-ASC-15 through the real sidecar: a curved kernel result (a cylinder unioned with a box, a mesh with a B-rep) has a tessellated
 * box short of its true extent by the chord sagitta; align, find_entities and find_contacts follow the exact box. Skipped without the binary / the
 * capability `shapeBounds`.
 */

import { afterAll, beforeAll, expect, it } from 'vitest';
import { setGeometryKernel } from '@core/geometry/kernel';
import { defaultContext } from '@core/commands/context';
import type { ExecutionContext } from '@core/commands/types';
import { execute } from '@core/commands/registry';
import { entityBoundsInDoc } from '@core/geometry/bounds';
import { createEmptyDocument, type CadDocument, type Vec3 } from '@core/model/types';
import type { IsolatedKernel } from '../src/kernel/isolatedKernel';
import { createNativeTestKernel, describeNativeWhen } from './kernelTestSupport';

const RADIUS = 50;

describeNativeWhen({ capabilities: ['shapeBounds'], label: 'exactBoundsConsumersNative' })(
  'exact bounds consumers on the native kernel',
  () => {
    let kernel: IsolatedKernel;
    beforeAll(() => {
      kernel = createNativeTestKernel();
      setGeometryKernel(kernel);
    }, 120_000);
    afterAll(() => {
      kernel.dispose();
      setGeometryKernel(null);
    });

    function curvedScene(): { doc: CadDocument; part: string; meshMaxY: number } {
      const ctx = { ...defaultContext(), kernel };
      let doc = createEmptyDocument();
      const cyl = execute(doc, 'add_cylinder', { radius: RADIUS, height: 100, position: [0, 0, 0] }, ctx);
      const knob = execute(cyl.document, 'add_box', { size: [10, 10, 10], position: [0, 0, 55] }, ctx);
      const union = execute(knob.document, 'boolean', { op: 'union', a: cyl.affected[0], b: knob.affected[0] }, ctx);
      expect(union.affected, union.summary).toHaveLength(1);
      doc = union.document;
      const part = union.affected[0] as string;
      return { doc, part, meshMaxY: entityBoundsInDoc(doc, doc.entities[part]!).max[1] };
    }

    it('the mesh box is short of the exact box on a curved part, and the exact box is the true extent', () => {
      const { doc, part, meshMaxY } = curvedScene();
      const ctx = { ...defaultContext(), kernel };
      const exact = execute(doc, 'measure_bounding_box', { entityId: part }, ctx).data as { max: number[]; bounds: string };
      expect(exact.bounds).toBe('exact');
      expect(exact.max[1]).toBeCloseTo(RADIUS, 6);
      expect(meshMaxY).toBeLessThan(RADIUS - 1e-6);
    });

    it('align max-y moves the part by the exact extent, not the tessellated one', () => {
      const { doc, part, meshMaxY } = curvedScene();
      const ctx = { ...defaultContext(), kernel };
      const ref = execute(doc, 'add_box', { size: [10, 10, 10], position: [300, 200, 0] }, ctx);
      const refMaxY = 205;
      const input = { targetIds: [part], edge: 'max-y', referenceId: ref.affected[0] };
      const exact = execute(ref.document, 'align', input, ctx);
      const meshed = execute(ref.document, 'align', input, { ...ctx, kernel: null });
      const dy = (r: typeof exact): number =>
        (r.document.entities[part]!.position as Vec3)[1] - (ref.document.entities[part]!.position as Vec3)[1];
      expect(dy(exact)).toBeCloseTo(refMaxY - RADIUS, 6);
      expect(dy(meshed)).toBeCloseTo(refMaxY - meshMaxY, 6);
      expect(dy(meshed) - dy(exact)).toBeGreaterThan(1e-6);
    });

    it('find_entities and find_contacts see the sliver between the mesh box and the exact box', () => {
      const { doc, part, meshMaxY } = curvedScene();
      const ctx = { ...defaultContext(), kernel };
      const probeY = (meshMaxY + RADIUS) / 2;
      const probe = execute(doc, 'add_box', { size: [2, 2, 2], position: [0, probeY + 1, 0] }, ctx);
      const probeId = probe.affected[0] as string;
      const filter = { overlapsBBox: [[-1, probeY, -1] as Vec3, [1, probeY + 0.0005, 1] as Vec3] };
      const found = (c: ExecutionContext): string[] =>
        (execute(probe.document, 'find_entities', filter, c).data as { matches: { id: string }[] }).matches.map((m) => m.id);
      expect(found(ctx)).toContain(part);
      expect(found({ ...ctx, kernel: null })).not.toContain(part);
      const pairs = (c: ExecutionContext): number =>
        (execute(probe.document, 'find_contacts', { entityIds: [part, probeId] }, c).data as { pairs: unknown[] }).pairs.length;
      expect(pairs(ctx)).toBeGreaterThanOrEqual(1);
      expect(pairs({ ...ctx, kernel: null })).toBe(0);
    });
  },
);
