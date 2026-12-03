/** `workspace_hierarchy` (S3P-CPY-07): the five Workspace Explorer tabs as read-only trees of { id, kind, name, children }. */
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { createEmptyDocument } from '@core/model/types';
import { apply, data, expectRefusal, ok } from '../../../helpers/commandAssertions';
import { constructionSeedDocument, scene } from './fixtures';

interface Node {
  id: string;
  kind: string;
  name: string;
  children: Node[];
}
interface Tab {
  tab: string;
  tree: Node[];
  counts: { nodes: number; byKind: Record<string, number> };
  truncated: boolean;
  maxNodes: number;
}
const tab = (doc: Parameters<typeof data>[0], name: string, extra: Record<string, unknown> = {}): Tab =>
  data<Tab>(doc, 'workspace_hierarchy', { tab: name, ...extra });
const kinds = (nodes: readonly Node[]): string[] => nodes.flatMap((node) => [node.kind, ...kinds(node.children)]);

describe('workspace_hierarchy', () => {
  const made = scene();
  const seeded = constructionSeedDocument();

  it('system: the pipe line holds its run, the HVAC system its duct run, the containment run its cable', () => {
    const result = tab(made.doc, 'system');
    const line = result.tree.find((node) => node.kind === 'pipe_line');
    expect(line).toMatchObject({ id: made.line, name: '100-P-1001-CS150' });
    expect(line?.children).toEqual([{ id: made.runId, kind: 'pipe_run', name: made.runId, children: [] }]);
    const hvac = result.tree.find((node) => node.kind === 'hvac_system');
    expect(hvac?.children.map((child) => [child.kind, child.id])).toEqual([['duct_run', made.ductId]]);
    const tray = result.tree.find((node) => node.kind === 'containment_run');
    expect(tray?.children).toMatchObject([{ kind: 'cable', id: made.cableId, name: 'C-101' }]);
    expect(result.counts.nodes).toBe(kinds(result.tree).length);
    expect(result.counts.byKind).toMatchObject({ pipe_line: 1, pipe_run: 1, hvac_system: 1, duct_run: 1, containment_run: 1, cable: 1 });
  });

  it('assembly: equipment with its foundation, a skid with its children, support assemblies with their supports', () => {
    let doc = apply(made.doc, 'add_equipment_foundation', { equipment: 'P-101', type: 'block', edgeMm: 100, heightMm: 400 });
    doc = apply(doc, 'add_skid', { tag: 'SK-1', name: 'Pump skid', children: ['P-101', 'V-101'], marginMm: 200 });
    const result = tab(doc, 'assembly');
    const skid = result.tree.find((node) => node.name === 'SK-1');
    expect(skid?.kind).toBe('equipment');
    expect(skid?.children.map((child) => child.name).sort()).toEqual(['P-101', 'V-101']);
    const pump = skid?.children.find((child) => child.name === 'P-101');
    expect(pump?.children).toEqual([
      { id: expect.stringMatching(/^efnd-/) as string, kind: 'foundation', name: 'P-101 foundation', children: [] },
    ]);
    expect(result.tree.some((node) => node.name === 'P-101')).toBe(false);
  });

  it('space: spaces by parent and kind; includeObjects lists the objects inside', () => {
    let doc = apply(made.doc, 'define_space', { name: 'U-100', kind: 'area', box: { min: [-3000, -3000, 0], max: [9000, 9000, 9000] } });
    doc = apply(doc, 'define_space', {
      name: 'KO-1',
      kind: 'keep_out',
      parentId: 'U-100',
      box: { min: [-1000, -1000, 0], max: [1000, 1000, 2000] },
    });
    const plain = tab(doc, 'space');
    expect(plain.tree).toMatchObject([{ name: 'U-100', kind: 'area', children: [{ name: 'KO-1', kind: 'keep_out', children: [] }] }]);
    const full = tab(doc, 'space', { includeObjects: true });
    expect(kinds(full.tree)).toContain('equipment');
    expect(full.counts.nodes).toBeGreaterThan(plain.counts.nodes);
  });

  it('wbs: the work-package tree; includeObjects lists the members each package names', () => {
    const result = tab(seeded, 'wbs');
    const area = result.tree.find((node) => node.id === 'CWA-1');
    expect(area).toMatchObject({ kind: 'cwa', name: 'Unit 100' });
    expect(area?.children[0]).toMatchObject({ id: 'CWP-1', kind: 'cwp' });
    expect(area?.children[0]?.children.map((node) => [node.id, node.kind])).toEqual([
      ['IWP-A', 'iwp'],
      ['IWP-B', 'iwp'],
    ]);
    const members = tab(seeded, 'wbs', { includeObjects: true });
    const a = members.tree[0]?.children[0]?.children[0];
    expect(a?.children.map((child) => child.kind)).toEqual(expect.arrayContaining(['system', 'object']));
  });

  it('analysis: a stress model holds its load cases and the runs it covers', () => {
    const created = ok(made.doc, 'create_stress_model', { name: 'P-1001', lineId: made.line, rule: 'B31.3-2018' });
    const result = tab(created.document, 'analysis');
    expect(result.tree).toHaveLength(1);
    expect(result.tree[0]).toMatchObject({ kind: 'stress_model', name: 'P-1001' });
    expect(kinds(result.tree[0]?.children ?? [])).toContain('pipe_run');
  });

  it('an empty document answers an empty tree on every tab, not a refusal', () => {
    for (const name of ['system', 'assembly', 'space', 'wbs', 'analysis']) {
      const result = execute(createEmptyDocument(), 'workspace_hierarchy', { tab: name });
      expect(result.rejected).toBeUndefined();
      expect(result.summary).toBe(`workspace_hierarchy ${name}: 0 node(s) under 0 root(s).`);
      expect((result.data as unknown as Tab).tree).toEqual([]);
    }
  });

  it('maxNodes cuts the tree and says so', () => {
    const result = tab(seeded, 'wbs', { maxNodes: 2 });
    expect(result.truncated).toBe(true);
    expect(result.counts.nodes).toBe(2);
    expect(execute(seeded, 'workspace_hierarchy', { tab: 'wbs', maxNodes: 2 }).summary).toContain('truncated at 2 node(s)');
  });

  it('a cut keeps the roots and counts the nodes of the tree it returns, on every tab', () => {
    const doc = apply(seeded, 'define_space', { name: 'U-1', kind: 'area', box: { min: [-3000, -3000, 0], max: [90000, 90000, 9000] } });
    const count = (nodes: Node[]): number => nodes.reduce((sum, node) => sum + 1 + count(node.children), 0);
    for (const name of ['system', 'assembly', 'space', 'wbs']) {
      const full = tab(doc, name, { includeObjects: true });
      for (const maxNodes of [1, 2, 3, 5]) {
        const cut = tab(doc, name, { includeObjects: true, maxNodes });
        expect(cut.counts.nodes, `${name} ${maxNodes}`).toBe(count(cut.tree));
        expect(cut.counts.nodes).toBeLessThanOrEqual(maxNodes);
        if (full.counts.nodes > 0) expect(cut.tree.length, `${name} ${maxNodes} keeps a root`).toBeGreaterThan(0);
        expect(cut.truncated).toBe(full.counts.nodes > maxNodes);
      }
    }
  });

  it('is read-only and pure, and refuses an unknown tab and a hostile maxNodes', () => {
    const before = structuredClone(seeded);
    const result = execute(seeded, 'workspace_hierarchy', { tab: 'wbs' });
    expect(result.document).toBe(seeded);
    expect(seeded).toEqual(before);
    expect(result.affected).toEqual([]);
    expect(execute(seeded, 'workspace_hierarchy', { tab: 'plant' }).rejected).toBe(true);
    expect(execute(seeded, 'workspace_hierarchy', { tab: 'wbs', maxNodes: 0 }).rejected).toBe(true);
    expectRefusal(seeded, 'workspace_hierarchy', { tab: 'wbs', maxNodes: 1e9 }, 'CMD_INVALID_PARAMS', 'maxNodes');
  });
});
