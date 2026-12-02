/**
 * P2-6: `readOnly` means "returns the SAME document". `execute` enforces it (CMD_READONLY_MUTATED), and every registered read-only command
 * keeps document identity on an empty and on a small seeded document, with no params and with its required params filled.
 * Isolated suite: installs a test-only plugin.
 */
import { describe, expect, it } from 'vitest';
import { execute, listCommands } from '@core/commands/registry';
import { commandCatalog, defineCommand, z } from '@core/commands/schema';
import type { ParamItemSpec, ParamSpec } from '@core/commands/types';
import { installPlugin } from '@core/plugins/host';
import { type CadDocument, createEmptyDocument } from '@core/model/types';
import { xy } from '../../helpers/xy';

/** A plausible value for one param: the first entity id for an id, the first enum member, unit numbers, `[0, 0, 0]` points. */
function sampleValue(key: string, spec: ParamSpec | ParamItemSpec, ids: readonly string[]): unknown {
  if (spec.enum !== undefined && spec.enum.length > 0) return spec.enum[0];
  if (spec.type === 'string') return /id$/i.test(key) ? (ids[0] ?? 'missing') : 'x';
  if (spec.type === 'number' || spec.type === 'integer') return 1;
  if (spec.type === 'boolean') return false;
  if (spec.type === 'array') return spec.items?.type === 'number' ? [0, 0, 0] : spec.items?.type === 'string' ? ids.slice(0, 2) : [];
  if (spec.type === 'object') return sampleParams(spec.properties ?? {}, spec.required ?? [], ids);
  return undefined;
}

function sampleParams(properties: Record<string, ParamSpec>, required: readonly string[], ids: readonly string[]): Record<string, unknown> {
  const params: Record<string, unknown> = {};
  for (const key of required) {
    const spec = properties[key];
    if (spec !== undefined) params[key] = sampleValue(key, spec, ids);
  }
  return params;
}

function seededDocument(): CadDocument {
  const actions = [
    { command: 'add_box', params: { size: [2, 3, 4] } },
    { command: 'add_cylinder', params: { radius: 1, height: 2, position: [5, 0, 0] } },
    { command: 'draw_polyline', params: { points: xy(0, 0, 10, 0, 10, 10), closed: false } },
    { command: 'draw_arc', params: { center: [20, 0], radius: 3, startAngle: 0, endAngle: 90 } },
    { command: 'add_sphere', params: { radius: 1, position: [0, 8, 0] } },
  ];
  const doc = execute(createEmptyDocument(), 'build_project', { actions }).document;
  expect(doc.order.length, execute(createEmptyDocument(), 'build_project', { actions }).summary).toBeGreaterThanOrEqual(4);
  return doc;
}

describe('every readOnly command keeps document identity', () => {
  const readOnly = listCommands().filter((def) => def.annotations?.readOnly === true);
  it('the registry has read-only commands to sweep', () => {
    expect(readOnly.length).toBeGreaterThan(50);
  });
  it('on an empty and a seeded document, with no params and with sampled required params', () => {
    const documents = [createEmptyDocument(), seededDocument()];
    const changed: string[] = [];
    for (const def of readOnly) {
      for (const doc of documents) {
        const required = sampleParams(def.paramsSchema.properties, def.paramsSchema.required, doc.order);
        for (const params of [{}, required]) {
          const result = execute(doc, def.name, params);
          if (result.document !== doc || result.error?.code === 'CMD_READONLY_MUTATED' || result.affected.length > 0)
            changed.push(`${def.name} ${JSON.stringify(params)}: ${result.summary}`);
        }
      }
    }
    expect(changed).toEqual([]);
  }, 120_000);
});

describe('execute refuses a readOnly command that returns a changed document', () => {
  const misbehaving = defineCommand({
    name: 'test_readonly_mutates',
    description: 'Test only: a read-only command that wrongly renames the document.',
    annotations: { readOnly: true },
    params: z.object({}),
    run: (doc) => ({ document: { ...doc, name: 'changed' }, summary: 'renamed', affected: [] }),
  });
  installPlugin({ name: 'test-readonly-mutates', toolset: 'test', commands: commandCatalog(misbehaving) });

  it('returns the input document, rejected with CMD_READONLY_MUTATED, and records no step', () => {
    const doc = createEmptyDocument();
    const result = execute(doc, 'test_readonly_mutates', {});
    expect(result.document).toBe(doc);
    expect(result.rejected).toBe(true);
    expect(result.error?.code).toBe('CMD_READONLY_MUTATED');
    expect(result.affected).toEqual([]);
    expect(result.summary).toMatch(/test_readonly_mutates rejected: CMD_READONLY_MUTATED/);
  });

  it('a well-behaved read-only query is untouched by the check', () => {
    const doc = seededDocument();
    const result = execute(doc, 'describe_scene', {});
    expect(result.document).toBe(doc);
    expect(result.rejected).toBeUndefined();
  });
});
