/** Coordination M1: todo_list, the provider registry and the check wrappers (FR-S3P-27, VC-S3P-25). */
import { afterEach, describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { createEmptyDocument, type CadDocument } from '@core/model/types';
import { registerBuiltinTodoProviders } from '@aec/systems/coordination/todo/builtinProviders';
import { fixCommandOf, normaliseFinding, severityOf, stateOf, wrapCheck } from '@aec/systems/coordination/todo/wrapCheck';
import { registerTodoProvider, todoProviders, unregisterTodoProvider } from '@aec/systems/coordination/todoProviders';
import { apply, data, ok } from '../../../helpers/commandAssertions';
import { expectPure } from '../../../helpers/expectNoOp';
import { feedPump } from '../../plant/pid/authoringFixtures';
import { rect } from '../../plant/structures/accessFixtures';
import { routedPumpToVessel } from '../../plant/piping/rteFixtures';

interface Todo {
  total: number;
  rows: Array<{
    provider: string;
    discipline: string;
    code: string;
    severity: string;
    state: string;
    objectIds: string[];
    message: string;
    fixCommand?: string;
  }>;
  counts: {
    byProvider: Record<string, number>;
    byState: Record<string, number>;
    bySeverity: Record<string, number>;
    byCode: Record<string, number>;
    byDiscipline: Record<string, number>;
  };
  providers: string[];
}
const todo = (doc: CadDocument, params: Record<string, unknown> = {}): Todo => data<Todo>(doc, 'todo_list', params);
const count = (doc: CadDocument, command: string, key: string): number =>
  (data<Record<string, unknown[]>>(doc, command, {})[key] as unknown[]).length;

const EXTRA = 'test_extra_provider';
afterEach(() => unregisterTodoProvider(EXTRA));

describe('todo_list (VC-S3P-25)', () => {
  it('rows = check_piping issues + check_equipment issues + check_plant_data findings on the routed pump-to-vessel scene', () => {
    const { doc } = routedPumpToVessel();
    const result = todo(doc);
    const piping = count(doc, 'check_piping', 'issues');
    const equipment = count(doc, 'check_equipment', 'issues');
    const plant = count(doc, 'check_plant_data', 'findings');
    expect(result.total).toBe(piping + equipment + plant);
    expect(result.rows).toHaveLength(result.total);
    expect(result.counts.byProvider).toEqual({ check_piping: piping, check_plant_data: plant });
    expect(result.providers).toEqual(expect.arrayContaining(['check_piping', 'check_equipment', 'check_plant_data', 'check_integrity']));
    expect(result.rows.find((row) => row.code === 'DAT_UNCLASSIFIED_ELEMENT')).toMatchObject({
      provider: 'check_plant_data',
      discipline: 'data',
      severity: 'warning',
      state: 'warning',
      fixCommand: 'assign_plant_object',
    });
  });

  it('orders rows by state, severity, code and first object id, and is deterministic', () => {
    const { doc } = routedPumpToVessel();
    registerTodoProvider({
      name: EXTRA,
      discipline: 'test',
      collect: () => [
        { code: 'Z_LATE', severity: 'warning', state: 'warning', objectIds: ['b'], message: 'w' },
        { code: 'A_ERR', severity: 'error', state: 'error', objectIds: ['z'], message: 'e2' },
        { code: 'A_ERR', severity: 'error', state: 'error', objectIds: ['a'], message: 'e1' },
        { code: 'M_STALE', severity: 'warning', state: 'out_of_date', objectIds: [], message: 'o' },
        { code: 'M_INCONS', severity: 'info', state: 'inconsistent', objectIds: ['q'], message: 'i' },
      ],
    });
    const first = todo(doc);
    const mine = first.rows.filter((row) => row.provider === EXTRA);
    expect(mine.map((row) => `${row.state}/${row.code}/${row.objectIds[0] ?? ''}`)).toEqual([
      'error/A_ERR/a',
      'error/A_ERR/z',
      'inconsistent/M_INCONS/q',
      'out_of_date/M_STALE/',
      'warning/Z_LATE/b',
    ]);
    const states = first.rows.map((row) => row.state);
    expect(states).toEqual(
      [...states].sort(
        (a, b) =>
          ['error', 'inconsistent', 'out_of_date', 'warning'].indexOf(a) - ['error', 'inconsistent', 'out_of_date', 'warning'].indexOf(b),
      ),
    );
    expect(todo(doc)).toEqual(first);
    expect(Object.keys(first.counts.byState)).toEqual(['error', 'inconsistent', 'out_of_date', 'warning']);
  });

  it('filters by discipline and state, limits the rows and keeps total and counts of the filtered set', () => {
    const { doc } = routedPumpToVessel();
    const all = todo(doc);
    const dataOnly = todo(doc, { disciplines: ['data'] });
    expect(dataOnly.rows.every((row) => row.discipline === 'data')).toBe(true);
    expect(dataOnly.total).toBe(all.counts.byDiscipline['data']);
    expect(todo(doc, { disciplines: ['nothing'] })).toMatchObject({ total: 0, rows: [] });
    expect(todo(doc, { states: ['out_of_date'] }).rows.every((row) => row.state === 'out_of_date')).toBe(true);
    const limited = todo(doc, { limit: 1 });
    expect(limited.rows).toHaveLength(1);
    expect(limited.total).toBe(all.total);
    expect(ok(doc, 'todo_list', { limit: 1 }).summary).toContain('first 1 returned');
  });

  it('registers a provider by name once (idempotent) and unregisters it', () => {
    const { doc } = routedPumpToVessel();
    const provider = {
      name: EXTRA,
      discipline: 'test',
      collect: () => [{ code: 'X', severity: 'info' as const, state: 'warning' as const, objectIds: [], message: 'm' }],
    };
    registerTodoProvider(provider);
    registerTodoProvider(provider);
    registerBuiltinTodoProviders();
    expect(todoProviders().filter((entry) => entry.name === EXTRA)).toHaveLength(1);
    expect(todo(doc).counts.byProvider[EXTRA]).toBe(1);
    unregisterTodoProvider(EXTRA);
    expect(todo(doc).counts.byProvider[EXTRA]).toBeUndefined();
  });

  it('turns a provider that throws and a wrapped check that is refused into a row (a check that did not run never reads as clean)', () => {
    const doc = createEmptyDocument();
    registerTodoProvider({
      name: EXTRA,
      discipline: 'test',
      collect: () => {
        throw new Error('boom');
      },
    });
    expect(todo(doc).rows).toEqual([
      expect.objectContaining({ provider: EXTRA, code: 'TODO_PROVIDER_FAILED', state: 'error', message: expect.stringContaining('boom') }),
    ]);
    registerTodoProvider(wrapCheck({ name: EXTRA, discipline: 'test', command: 'check_pipe_spec', params: {}, key: 'issues' }));
    expect(todo(doc).rows).toEqual([
      expect.objectContaining({
        provider: EXTRA,
        code: 'TODO_CHECK_FAILED',
        message: expect.stringContaining('check_pipe_spec did not run'),
      }),
    ]);
  });

  it('is pure and answers on an empty document', () => {
    const { doc } = routedPumpToVessel();
    expectPure(doc, () => execute(doc, 'todo_list', {}));
    expect(todo(createEmptyDocument())).toMatchObject({ total: 0, rows: [] });
  });

  it('wraps check_pid / check_pid_3d only when the document has a P&ID, and check_access only when it has access elements', () => {
    const withoutPid = routedPumpToVessel().doc;
    expect(todo(withoutPid).counts.byProvider['check_pid_3d']).toBeUndefined();
    const pid = feedPump();
    const result = todo(pid);
    expect(result.counts.byProvider['check_pid_3d'] ?? 0).toBe(count(pid, 'check_pid_3d', 'items'));
    expect(result.counts.byProvider['check_pid'] ?? 0).toBe(count(pid, 'check_pid', 'items'));
    expect(result.providers).toContain('check_pid_3d');
    let deck = apply(createEmptyDocument(), 'set_units', { units: 'mm' });
    deck = apply(deck, 'add_level', { name: 'Grade', elevation: 0, height: 3000 });
    expect(todo(deck).counts.byProvider['check_access']).toBeUndefined();
    deck = apply(deck, 'add_slab', { boundary: rect(0, 0, 3000, 2000), thickness: 30, levelId: 'level-1' });
    const access = data<{ findings: unknown[] }>(deck, 'check_access', { rulesets: ['iso_14122', 'osha_1910'] }).findings.length;
    expect(access).toBeGreaterThan(0);
    expect(todo(deck).counts.byProvider['check_access']).toBe(access);
  });
});

describe('check normalisation', () => {
  it('maps severities, states and the fix command of a finding', () => {
    expect(['fail', 'error', 'warn', 'warning', 'info', undefined].map(severityOf)).toEqual([
      'error',
      'error',
      'warning',
      'warning',
      'info',
      'info',
    ]);
    expect(stateOf('P3D_NOT_IN_PID', 'error')).toBe('inconsistent');
    expect(stateOf('STA_PLATFORM_STALE', 'error')).toBe('out_of_date');
    expect(stateOf('RTE_OPEN_END', 'error')).toBe('error');
    expect(stateOf('RTE_OPEN_END', 'info')).toBe('warning');
    expect(fixCommandOf('Draw it with add_pid_line, or Route_Pipe or route_pipe.')).toBe('add_pid_line');
    expect(fixCommandOf('not_a_command_at_all only')).toBeUndefined();
    expect(fixCommandOf(undefined)).toBeUndefined();
  });

  it('normalises a record with a code and drops anything else', () => {
    expect(
      normaliseFinding({ code: 'X_1', severity: 'fail', ids: ['a', 3, 'b'], message: 'm', remediation: 'use delete_entities' }),
    ).toEqual({ code: 'X_1', severity: 'error', state: 'error', objectIds: ['a', 'b'], message: 'm', fixCommand: 'delete_entities' });
    expect(normaliseFinding({ code: 'X_2' })).toEqual({ code: 'X_2', severity: 'info', state: 'warning', objectIds: [], message: 'X_2' });
    expect(normaliseFinding({ message: 'no code' })).toBeNull();
    expect(normaliseFinding('text')).toBeNull();
  });
});
