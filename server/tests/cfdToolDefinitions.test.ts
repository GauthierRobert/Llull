/** The flow result-query host tools the server defines from the cfd plugin's own zod params (`src/cfd/cfdToolDefinitions.ts`). */
import { describe, expect, it } from 'vitest';
import { HOST_DEFINED_FLOW_TOOLS } from '@protocol/nativeTools';
import { buildHostToolDefinitions, toolsetOf } from '@protocol/index';
import { cfdToolDefinitions } from '../src/cfd/cfdToolDefinitions';
import { exchangeToolDefinitions } from '../src/cli/exchange';
import { runCfdTool } from '../src/cfd/cfdTools';

describe('cfd tool definitions', () => {
  it('define exactly the flow tools the protocol names for the toolsets, in the flow toolset', () => {
    expect(cfdToolDefinitions().map((tool) => tool.name)).toEqual(HOST_DEFINED_FLOW_TOOLS);
    for (const name of HOST_DEFINED_FLOW_TOOLS) expect(toolsetOf(name), name).toBe('flow');
  });

  it('are injected into the CLI catalog only by the host', () => {
    const names = exchangeToolDefinitions().map((tool) => tool.name);
    for (const name of HOST_DEFINED_FLOW_TOOLS) expect(names, name).toContain(name);
    expect(buildHostToolDefinitions().map((tool) => tool.name)).not.toContain('cfd_probe');
  });

  it('cfd_render takes render_view params plus caseId (required), slice and streamlines', () => {
    const render = cfdToolDefinitions().find((tool) => tool.name === 'cfd_render');
    expect(render?.inputSchema.properties).toHaveProperty('view');
    expect(render?.inputSchema.properties['slice']?.properties).toHaveProperty('normal');
    expect(render?.inputSchema.properties['slice']?.properties).not.toHaveProperty('caseId');
    expect(render?.inputSchema.required).toContain('caseId');
  });

  it('refuses invalid cfd_stop / cfd_render / cfd_solve params with CFD_PARAM_INVALID before anything runs', async () => {
    const host = { getDoc: (): never => ({}) as never, applyCommand: (): never => ({}) as never };
    const deps = {} as never;
    for (const [name, params, path] of [
      ['cfd_stop', {}, 'caseId'],
      ['cfd_render', { caseId: 'c1', slice: { origin: [0, 0, 0] } }, 'slice.normal'],
      ['cfd_solve', { caseId: 'c1', latticeMach: 0.5 }, 'latticeMach'],
    ] as const) {
      const outcome = await runCfdTool(name, params, host, deps);
      expect(outcome, name).toMatchObject({ isError: true, changed: false, data: { code: 'CFD_PARAM_INVALID' } });
      expect(outcome.error?.paths, name).toContain(path);
    }
  });
});
