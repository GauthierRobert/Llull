/** `defineHostTool` (`@protocol/hostTool`): one zod object gives a host tool its JSON schema (the registry's `toParamsSchema`) and its validation. */
import { describe, expect, it } from 'vitest';
import { toParamsSchema, z } from '@core/commands/schema';
import { defineHostTool } from '@protocol/hostTool';

const params = z.object({
  id: z.string().min(1).describe('Id of the thing.'),
  timeoutS: z.number().optional().describe('Wall-clock limit in seconds.'),
  mode: z.enum(['a', 'b']).optional().describe('a (default) or b.'),
});

const tool = defineHostTool({
  name: 'demo_tool',
  description: 'A demo host tool.',
  params,
  ranges: { timeoutS: { minimum: 1, maximum: 60 } },
  annotations: { readOnly: true },
});

describe('defineHostTool', () => {
  it('derives the JSON schema with toParamsSchema and adds the advertised ranges', () => {
    const definition = tool.definition();
    const derived = toParamsSchema(params);
    expect(definition).toEqual({
      name: 'demo_tool',
      description: 'A demo host tool.',
      inputSchema: {
        ...derived,
        properties: { ...derived.properties, timeoutS: { ...derived.properties['timeoutS'], minimum: 1, maximum: 60 } },
      },
      annotations: { readOnly: true },
    });
    expect(definition.inputSchema.required).toEqual(['id']);
  });

  it('parses valid params, keeps undeclared keys and treats absent or non-object args as empty', () => {
    expect(tool.parse({ id: 'x', mode: 'b', extra: 1 })).toEqual({ ok: true, params: { id: 'x', mode: 'b', extra: 1 } });
    expect(defineHostTool({ name: 'none', description: 'd', params: z.object({}) }).parse('not an object')).toEqual({
      ok: true,
      params: {},
    });
    expect(tool.parse(undefined).ok).toBe(false);
  });

  it('refuses invalid params with the CMD_INVALID_PARAMS outcome naming every bad path, and never clamps a range itself', () => {
    const refused = tool.parse({ id: '', mode: 'c' });
    expect(refused.ok).toBe(false);
    if (refused.ok) return;
    expect(refused.outcome).toMatchObject({ isError: true, affected: [], data: { code: 'CMD_INVALID_PARAMS' } });
    expect(refused.outcome.summary).toMatch(/^demo_tool CMD_INVALID_PARAMS: invalid params — id: .*mode: .*nothing was run\.$/);
    expect(refused.outcome.error).toMatchObject({ code: 'CMD_INVALID_PARAMS', paths: ['id', 'mode'] });
    expect(refused.outcome.error?.remediation).toContain('llull describe demo_tool');
    expect(tool.parse({ id: 'x', timeoutS: 500 })).toEqual({ ok: true, params: { id: 'x', timeoutS: 500 } });
  });

  it("uses the tool family's own code, extends the schema, and omits empty annotations", () => {
    const family = defineHostTool({
      name: 'family_tool',
      description: 'd',
      params: z.object({ caseId: z.string().describe('Case.') }),
      extendSchema: (own) => ({ ...own, properties: { ...own.properties, view: { type: 'string', description: 'View.' } } }),
      annotations: {},
      invalidCode: 'FAM_PARAM_INVALID',
    });
    const definition = family.definition();
    expect(Object.keys(definition.inputSchema.properties)).toEqual(['caseId', 'view']);
    expect(definition).not.toHaveProperty('annotations');
    const refused = family.parse({});
    expect(refused.ok ? null : refused.outcome.data).toEqual({ code: 'FAM_PARAM_INVALID' });
  });

  it('refuses a property without .describe() at declaration, like defineCommand', () => {
    expect(() => defineHostTool({ name: 'bad', description: 'd', params: z.object({ id: z.string() }) })).toThrow(/needs a \.describe\(\)/);
  });
});
