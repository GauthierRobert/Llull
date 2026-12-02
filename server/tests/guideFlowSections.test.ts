/** The contact / flow (CFD) / flight sections of `llull guide`: every command they name exists and every key=value of an example is a real param. */

import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, expect } from 'vitest';
import { buildAllTools, CONVENTIONS_GUIDE } from '@protocol/index';
import { FLOW_GUIDE_SECTIONS } from '@protocol/conventionsFlow';
import { cfdToolDefinitions } from '../src/cfd/cfdToolDefinitions';

const tools = new Map(buildAllTools(cfdToolDefinitions()).map((tool) => [tool.name, tool]));
const spans = [...FLOW_GUIDE_SECTIONS.matchAll(/`([^`]+)`/g)].map((match) => match[1] ?? '');
const ROOT = join(__dirname, '..', '..');
const collectCodes = (dir: string): string[] =>
  readdirSync(join(ROOT, dir))
    .filter((file) => file.endsWith('.ts'))
    .flatMap((file) => [...readFileSync(join(ROOT, dir, file), 'utf8').matchAll(/CNT_[A-Z_]+/g)].map((match) => match[0]));
const NAME = /^[a-z][a-z0-9]*(_[a-z0-9]+)+$/;

/** An example call: a span starting with a tool-looking name, optionally prefixed by `llull`. */
function callOf(span: string): { name: string; rest: string } | undefined {
  const [head = '', ...tail] = span.replace(/^llull /, '').split(/\s+/);
  return NAME.test(head) ? { name: head, rest: tail.join(' ') } : undefined;
}

describe('guide sections: contact, flow, flight', () => {
  it('is part of the printed guide with its three headings', () => {
    expect(CONVENTIONS_GUIDE).toContain(FLOW_GUIDE_SECTIONS);
    for (const heading of [/^## 23\. Contact/m, /^## 24\. Flow simulation/m, /^## 25\. Flight/m])
      expect(FLOW_GUIDE_SECTIONS).toMatch(heading);
  });

  it('names only commands that exist (a snake_case span heading a call, or a bare tool mention)', () => {
    const calls = spans.flatMap((span) => callOf(span) ?? []);
    expect(calls.length).toBeGreaterThan(30);
    expect(calls.filter((call) => !tools.has(call.name)).map((call) => call.name)).toEqual([]);
  });

  it('covers the new CFD overlay / file flow and the flight surface', () => {
    for (const name of [
      'cfd_slice',
      'cfd_streamlines',
      'cfd_render',
      'run_flight',
      'flight_report',
      'render_motion',
      'define_flight_scenario',
    ])
      expect(FLOW_GUIDE_SECTIONS).toContain(name);
    expect(FLOW_GUIDE_SECTIONS).toMatch(/overlay=cfd/);
    expect(FLOW_GUIDE_SECTIONS).toMatch(/detail=poses/);
    expect(FLOW_GUIDE_SECTIONS).toMatch(/flightScenario=/);
  });

  it('documents the bolted-joint flow with real commands, params and CNT codes', () => {
    for (const name of [
      'add_bolt_pretension',
      'delete_bolt_pretension',
      'joint_from_fastener_stack',
      'joint_stiffness_from_fe',
      'bolted_joint_check',
      'contact_report',
      'check_contact',
    ])
      expect(FLOW_GUIDE_SECTIONS).toContain(name);
    const section = /6\. Bolted joint[\s\S]*?(?=\n## 24)/.exec(FLOW_GUIDE_SECTIONS)?.[0] ?? '';
    const codes = [...section.matchAll(/CNT_[A-Z_]+/g)].map((match) => match[0]);
    expect(codes).toEqual(expect.arrayContaining(['CNT_SEPARATED', 'CNT_SLIP', 'CNT_PRELOAD_MISMATCH', 'CNT_NUT_FACTOR_MISSING']));
    const known = new Set([...(['packages/domain-cae/src/contact'] as const)].flatMap((dir) => collectCodes(dir)));
    expect(codes.filter((code) => !known.has(code))).toEqual([]);
    for (const [name, keys] of [
      ['add_bolt_pretension', ['analysisId', 'name', 'entityId', 'section', 'preload', 'preloadStepId', 'lockAfter']],
      ['joint_from_fastener_stack', ['analysisId', 'stackId', 'boltEntityId', 'preload', 'preloadStepId']],
      ['joint_stiffness_from_fe', ['analysisId', 'pretension', 'loadProbe', 'stepId']],
    ] as const) {
      const known = new Set(Object.keys(tools.get(name)?.inputSchema.properties ?? {}));
      expect(keys.filter((key) => !known.has(key))).toEqual([]);
      for (const key of keys) expect(section).toContain(key);
    }
  });

  it('uses only real params in key=value examples (checked against each tool schema)', () => {
    const problems: string[] = [];
    for (const span of spans) {
      const call = callOf(span);
      const tool = call === undefined ? undefined : tools.get(call.name);
      if (call === undefined || tool === undefined) continue;
      const known = new Set(Object.keys(tool.inputSchema.properties));
      for (const key of call.rest.matchAll(/(?:^|\s)([A-Za-z][A-Za-z0-9]*)=/g))
        if (!known.has(key[1] ?? '')) problems.push(`${call.name}: ${key[1]}`);
    }
    expect(problems).toEqual([]);
  });

  it('keeps JSON examples parseable and the cfd overlay options valid', () => {
    for (const span of spans) {
      for (const json of span.matchAll(/='(\{[^']*\}|\[[^']*\])'/g)) {
        const text = json[1] ?? '';
        if (!/[.…]{2,}|…|\[x,y,z\]/.test(text)) expect(() => JSON.parse(text), text).not.toThrow();
      }
    }
    const overlay = spans.find((span) => span.includes('overlay=cfd')) ?? '';
    const options = /overlayOptions='(\{.*\})'/.exec(overlay)?.[1] ?? '';
    const parsed: unknown = JSON.parse(options.replace(/<sha256>/g, 'a'.repeat(64)));
    expect(parsed).toMatchObject({ cfd: { caseId: 'c1' } });
  });
});
