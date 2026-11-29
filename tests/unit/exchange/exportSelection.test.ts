/** Selection-only export (EN12): `useSelection` on every exporter, same semantics and refusals. */
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { defaultContext } from '@core/commands/context';
import type { CommandResult, ExecutionContext } from '@core/commands/types';
import { createEmptyDocument, type CadDocument } from '@core/model/types';
import { expectPure } from '../../helpers/expectNoOp';
import { fakeXdeKernel } from '../../helpers/fakeXdeKernel';

function model(): { doc: CadDocument; a: string; b: string; line: string; circle: string } {
  let doc = createEmptyDocument();
  doc = execute(doc, 'add_box', { size: [10, 10, 10], position: [0, 0, 0] }).document;
  doc = execute(doc, 'add_box', { size: [5, 5, 5], position: [50, 0, 0] }).document;
  const line = execute(doc, 'draw_polyline', {
    points: [
      [0, 0],
      [10, 0],
    ],
  });
  const circle = execute(line.document, 'draw_rectangle', { width: 4, height: 3, position: [20, 0, 0] });
  doc = circle.document;
  const [a, b] = doc.order as [string, string];
  return { doc, a, b, line: line.affected[0] as string, circle: circle.affected[0] as string };
}

const select = (doc: CadDocument, ...ids: string[]): CadDocument => ({ ...doc, selection: ids });
const code = (result: CommandResult): string | undefined => result.error?.code;
const exactCtx = (): ExecutionContext => ({ ...defaultContext(), kernel: fakeXdeKernel({}).kernel });

describe('useSelection: 3D exporters', () => {
  it.each(['export_stl', 'export_obj', 'export_3mf', 'export_gltf'] as const)('%s exports only the selected body', (command) => {
    const { doc, b } = model();
    const all = execute(doc, command, {});
    const one = execute(select(doc, b), command, { useSelection: true });
    expect(one.rejected).toBeUndefined();
    expect(one.summary).not.toBe(all.summary);
    const same = execute(doc, command, { entityIds: [b] });
    expect(one.summary).toBe(same.summary);
  });

  it('export_obj object records name the selected entity only', () => {
    const { doc, a, b } = model();
    const text = (execute(select(doc, b), 'export_obj', { useSelection: true }).data as { text: string }).text;
    expect(text.match(/^o /gm)).toHaveLength(1);
    expect(text).toContain(`o ${b}`);
    expect(text).not.toContain(`o ${a}`);
  });

  it.each(['export_stl', 'export_obj', 'export_3mf', 'export_gltf', 'export_dxf', 'export_svg'] as const)(
    '%s: an empty selection is refused, never everything',
    (command) => {
      const { doc } = model();
      const result = execute(doc, command, { useSelection: true });
      expect(result.rejected).toBe(true);
      expect(code(result)).toBe('EXPORT_SELECTION_EMPTY');
      expect(result.document).toBe(doc);
      expect(result.affected).toEqual([]);
    },
  );

  it.each(['export_stl', 'export_obj', 'export_3mf', 'export_gltf', 'export_dxf', 'export_svg'] as const)(
    '%s: useSelection together with explicit ids is refused',
    (command) => {
      const { doc, a, line } = model();
      const params = command === 'export_dxf' || command === 'export_svg' ? { ids: [line] } : { entityIds: [a] };
      const result = execute(select(doc, a, line), command, { ...params, useSelection: true });
      expect(code(result)).toBe('EXPORT_SELECTION_CONFLICT');
    },
  );

  it('a selection with no entity of the exporter dimension is refused', () => {
    const { doc, a, line } = model();
    expect(code(execute(select(doc, line), 'export_stl', { useSelection: true }))).toBe('EXPORT_SELECTION_EMPTY');
    expect(code(execute(select(doc, a), 'export_dxf', { useSelection: true }))).toBe('EXPORT_SELECTION_EMPTY');
    expect(code(execute(select(doc, 'gone'), 'export_stl', { useSelection: true }))).toBe('EXPORT_SELECTION_EMPTY');
  });

  it('useSelection:false keeps the existing meaning (everything)', () => {
    const { doc, b } = model();
    expect(execute(select(doc, b), 'export_stl', { useSelection: false }).summary).toBe(execute(doc, 'export_stl', {}).summary);
  });

  it('is pure', () => {
    const { doc, a } = model();
    expectPure(select(doc, a), () => execute(select(doc, a), 'export_stl', { useSelection: true }));
  });
});

describe('useSelection: 2D exporters', () => {
  it('export_dxf / export_svg write only the selected 2D entities and ignore selected solids', () => {
    const { doc, a, line, circle } = model();
    const dxf = execute(select(doc, line, a), 'export_dxf', { useSelection: true });
    expect((dxf.data as { exported: string[] }).exported).toEqual([line]);
    const svg = execute(select(doc, circle), 'export_svg', { useSelection: true });
    expect((svg.data as { exported: string[] }).exported).toEqual([circle]);
  });

  it('keeps only the layers the selection uses', () => {
    const { doc: base, line, circle } = model();
    let doc = base;
    const layer = execute(doc, 'add_layer', { name: 'Walls' });
    doc = execute(layer.document, 'set_entity_layer', { entityId: circle, layerId: layer.affected[0] as string }).document;
    const layers = (execute(select(doc, line), 'export_dxf', { useSelection: true }).data as { layers: string[] }).layers;
    expect(layers).not.toContain('Walls');
    const both = (execute(select(doc, line, circle), 'export_dxf', { useSelection: true }).data as { layers: string[] }).layers;
    expect(both).toContain('Walls');
  });
});

describe('useSelection: exact exporters', () => {
  it('export_step_ap242 exports only the selection', () => {
    const { doc, b } = model();
    const result = execute(select(doc, b), 'export_step_ap242', { useSelection: true }, exactCtx());
    expect((result.data as { entityIds: string[] }).entityIds).toEqual([b]);
  });

  it.each(['export_step_ap242', 'export_iges'] as const)(
    '%s refuses an empty selection and a selection plus ids, before touching the kernel',
    (command) => {
      const { doc, a } = model();
      expect(code(execute(doc, command, { useSelection: true }, exactCtx()))).toBe('EXPORT_SELECTION_EMPTY');
      expect(code(execute(select(doc, a), command, { useSelection: true, entityIds: [a] }, exactCtx()))).toBe('EXPORT_SELECTION_CONFLICT');
    },
  );
});
