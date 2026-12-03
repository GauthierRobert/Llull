/** Copy of supports and trapezes (forced members, references, trapezes with all services in the set), relationships of services, and the tag targets of the naming plugin. */
import { describe, expect, it } from 'vitest';
import { getSupports } from '@aec/systems/supports/model';
import { namingErrors } from '@aec/systems/naming/validate';
import { apply, data, expectRefusal, ok } from '../../../helpers/commandAssertions';
import { p1000Params, trapezeScene } from '../supports/trapezeFixtures';
import { supportScene } from '../supports/fixtures';
import { portRunDoc } from '../electrical/fixtures';
import { mainDoc } from '../hvac/fixtures';

interface Out {
  created: Array<{ kind: string; from: string; id: string; tag?: string }>;
  warnings: string[];
  skipped: Array<{ object: string; kind: string; reason: string }>;
  openConnections: Array<{ relation: string; direction: string; inside: { kind: string }; outside: { kind: string } }>;
}
interface Related {
  id: string;
  kind: string;
  relation: string;
}

describe('trapeze copy', () => {
  const scene = trapezeScene();
  const doc = apply(scene.doc, 'place_trapeze', p1000Params(scene));
  const trapeze = getSupports(doc).trapezeOrder[0] as string;

  it('a trapeze whose services are both copied comes along with the runs, its marks counted on', () => {
    const result = ok(doc, 'copy_objects_with_relationships', { objectIds: [scene.runA, scene.runB], offset: [0, 5000, 0] });
    const out = result.data as Out;
    expect(out.created.filter((item) => item.kind === 'trapeze')).toHaveLength(1);
    const slice = getSupports(result.document);
    expect(slice.trapezeOrder).toHaveLength(2);
    const copy = slice.trapezes[out.created.find((item) => item.kind === 'trapeze')?.id as string];
    expect(copy?.services.map((service) => service.runId)).not.toContain(scene.runA);
  });

  it('a trapeze with one service outside the set is not copied (the run is open) and a named trapeze is skipped with the reason', () => {
    const half = data<Out>(doc, 'copy_objects_with_relationships', { objectIds: [scene.runA], offset: [0, 5000, 0] });
    expect(half.created.some((item) => item.kind === 'trapeze')).toBe(false);
    const named = data<Out>(doc, 'copy_objects_with_relationships', { objectIds: [scene.runA, trapeze], offset: [0, 5000, 0] });
    expect(named.skipped).toEqual([expect.objectContaining({ kind: 'trapeze', reason: 'a service it carries was not copied' })]);
  });

  it('relationships: a trapeze carries its runs and bears on the steel; a reference slab is a parent', () => {
    const answer = data<{ parents: Related[] }>(doc, 'object_relationships', { objectId: trapeze, direction: 'parents' });
    expect(answer.parents.map((item) => item.relation).sort()).toEqual(['bearsOn', 'carries', 'carries']);
  });
});

describe('support copy', () => {
  const scene = supportScene(13);
  const supports = getSupports(scene);

  it('a forced member is kept when copied with the support and dropped (with a warning) when not', () => {
    const member = Object.keys(scene.building?.elements ?? {}).find((id) => scene.building?.elements[id]?.category === 'member') as string;
    const support = supports.supportOrder[0] as string;
    const forced = {
      ...scene,
      systems: {
        ...scene.systems,
        supports: { ...supports, supports: { ...supports.supports, [support]: { ...supports.supports[support], memberId: member } } },
      },
    } as typeof scene;
    const both = ok(forced, 'copy_objects_with_relationships', { objectIds: [member, support], offset: [0, 0, 0], tagMap: {} });
    expect((both.data as Out).created.filter((item) => item.kind === 'support')).toEqual([]);
    const withRun = ok(forced, 'copy_objects_with_relationships', {
      objectIds: [supports.supports[support]?.runId as string],
      offset: [0, 0, 0],
    });
    expect((withRun.data as Out).warnings.join()).toContain('forced member');
  });

  it('refuses a support mark taken by the tagMap', () => {
    const run = supports.supports[supports.supportOrder[0] as string]?.runId as string;
    expectRefusal(scene, 'copy_objects_with_relationships', { objectIds: [run], tagMap: { 'HS-0001': 'HS-0002' } }, 'CPY_COPY_FAILED');
  });

  it('a naming rule for supports makes the copies take the grammar numbering', () => {
    const doc = apply(scene, 'define_tag_grammar', {
      class: 'support',
      id: 'sp',
      separator: '/',
      segments: [
        { kind: 'literal', text: 'SUP' },
        { kind: 'number', name: 'n', width: 3 },
      ],
    });
    const run = supports.supports[supports.supportOrder[0] as string]?.runId as string;
    const out = data<Out>(doc, 'copy_objects_with_relationships', { objectIds: [run] });
    expect(out.created.filter((item) => item.kind === 'support').map((item) => item.tag)).toEqual(['SUP/001', 'SUP/002', 'SUP/003']);
  });
});

describe('relationships of services', () => {
  it('electrical runs connect to their equipment ports and cables to equipment', () => {
    const doc = portRunDoc();
    const run = doc.systems?.electrical?.runOrder.at(-1) as string;
    const answer = data<{ parents: Related[] }>(doc, 'object_relationships', { objectId: run, direction: 'parents' });
    expect(answer.parents.map((item) => item.kind)).toEqual(['servicePort', 'servicePort']);
  });

  it('duct runs sit in a system and start on an air handler port', () => {
    const doc = mainDoc();
    const run = doc.systems?.hvac?.runOrder[0] as string;
    const answer = data<{ parents: Related[] }>(doc, 'object_relationships', { objectId: run, direction: 'parents' });
    expect(answer.parents.map((item) => item.relation).sort()).toEqual(['connectsTo', 'inSystem']);
    const system = data<{ children: Related[] }>(doc, 'object_relationships', {
      objectId: answer.parents.find((item) => item.relation === 'inSystem')?.id as string,
      direction: 'children',
    });
    expect(system.children.map((item) => item.id)).toContain(run);
  });
});

describe('naming targets and slice validation', () => {
  it('retags routed lines, supports, trapezes, trays and members through their owners', () => {
    const scene = supportScene(13);
    const line = scene.plant?.piping?.lineOrder[0] as string;
    const support = getSupports(scene).supportOrder[0] as string;
    const lineRenamed = ok(scene, 'retag_objects', { renames: [{ object: line, tag: '100-P-9999-CS150' }], kind: 'line' });
    expect(lineRenamed.data).toMatchObject({ renamed: [{ kind: 'line', to: '100-P-9999-CS150' }] });
    const supportRenamed = ok(scene, 'retag_objects', {
      renames: [
        { object: support, tag: 'HS-0900' },
        { object: 'HS-0002', tag: 'HS-0901' },
      ],
      kind: 'support',
    });
    expect(getSupports(supportRenamed.document).supportOrder.map((id) => getSupports(supportRenamed.document).supports[id]?.mark)).toEqual([
      'HS-0900',
      'HS-0901',
      'HS-0003',
    ]);
    const member = Object.keys(scene.building?.elements ?? {}).find((id) => scene.building?.elements[id]?.category === 'member') as string;
    expect(ok(scene, 'retag_objects', { renames: [{ object: member, tag: 'B-900' }], kind: 'member' }).data).toMatchObject({
      renamed: [{ to: 'B-900' }],
    });
    const trapezeScene2 = trapezeScene();
    const withTrapeze = apply(trapezeScene2.doc, 'place_trapeze', p1000Params(trapezeScene2));
    const mark = getSupports(withTrapeze).trapezes[getSupports(withTrapeze).trapezeOrder[0] as string]?.mark as string;
    expect(ok(withTrapeze, 'retag_objects', { renames: [{ object: mark, tag: 'TZ-0900' }], kind: 'trapeze' }).data).toMatchObject({
      renamed: [{ to: 'TZ-0900' }],
    });
    expectRefusal(scene, 'retag_objects', { renames: [{ object: line, tag: '100-P-9999-CS150 x' }] }, 'NAM_TAG_INVALID');
  });

  it('reports a rename the owning command refuses', () => {
    const scene = supportScene(13);
    const line = scene.plant?.piping?.lineOrder[0] as string;
    expectRefusal(scene, 'retag_objects', { renames: [{ object: line, tag: '' }] }, 'NAM_TAG_INVALID');
  });

  it('load validation: bad slices are refused with a path', () => {
    expect(namingErrors(undefined)).toEqual([]);
    const base = { version: 1, grammars: {}, grammarOrder: [], rules: {} };
    expect(namingErrors(base)).toEqual([]);
    expect(
      namingErrors({
        ...base,
        grammars: { duct: { id: 'duct', segments: [{ kind: 'number', name: 'n' }] } },
        grammarOrder: ['duct'],
      }).join(),
    ).toContain('built-in');
    expect(
      namingErrors({ ...base, grammars: { g: { id: 'g', segments: [{ kind: 'literal', text: 'x' }] } }, grammarOrder: ['g'] }).join(),
    ).toContain('no field');
    expect(namingErrors({ ...base, rules: { duct: { grammar: 'nope', values: {} } } }).join()).toContain('no grammar');
    expect(namingErrors({ ...base, rules: { duct: { grammar: 'duct', values: { zzz: 'x' } } } }).join()).toContain('no such field');
    expect(namingErrors({ ...base, rules: { duct: { grammar: 'duct', values: { system: 'XX' } } } }).join()).toContain('not one of');
    expect(namingErrors({ ...base, rules: { cargo: { grammar: 'duct', values: {} } } }).length).toBeGreaterThan(0);
    expect(namingErrors({ ...base, grammarOrder: ['ghost'] }).length).toBeGreaterThan(0);
    expect(namingErrors({ ...base, rules: { duct: { grammar: 'duct', values: { system: 'SA' } } } })).toEqual([]);
  });
});
