/**
 * The built-in To Do providers: the plant and building checks that list findings per object, wrapped through the registry (L10), plus the integrity check.
 */

import { getBuilding } from '@aec/building/model';
import { getPid } from '@aec/plant/pid/state';
import type { CadDocument } from '@core/model/types';
import { integrityFindings } from '../integrity/findings';
import { registerTodoProvider, type TodoProvider } from '../todoProviders';
import { wrapCheck } from './wrapCheck';

const ACCESS_CATEGORIES: ReadonlySet<string> = new Set(['stair', 'steelStair', 'railing', 'ladder', 'slab', 'grating', 'assembly']);

const hasElectrical = (doc: CadDocument): boolean => doc.systems?.electrical !== undefined;

const hasPid = (doc: CadDocument): boolean => getPid(doc).itemOrder.length > 0;

function hasAccessElements(doc: CadDocument): boolean {
  const building = getBuilding(doc);
  return building.elementOrder.some((id) => ACCESS_CATEGORIES.has(building.elements[id]?.category ?? ''));
}

const integrityProvider: TodoProvider = {
  name: 'check_integrity',
  discipline: 'integrity',
  collect: (doc) =>
    integrityFindings(doc).map((finding) => ({
      code: finding.code,
      severity: 'error',
      state: 'inconsistent',
      objectIds: finding.objectIds,
      message: finding.message,
      fixCommand: 'repair_integrity',
    })),
};

export const BUILTIN_TODO_PROVIDERS: readonly TodoProvider[] = [
  wrapCheck({ name: 'check_piping', discipline: 'piping', command: 'check_piping', params: {}, key: 'issues' }),
  wrapCheck({ name: 'check_equipment', discipline: 'equipment', command: 'check_equipment', params: {}, key: 'issues' }),
  wrapCheck({ name: 'check_plant_data', discipline: 'data', command: 'check_plant_data', params: {}, key: 'findings' }),
  wrapCheck({ name: 'check_pid', discipline: 'pid', command: 'check_pid', params: {}, key: 'items', when: hasPid }),
  wrapCheck({ name: 'check_pid_3d', discipline: 'pid', command: 'check_pid_3d', params: {}, key: 'items', when: hasPid }),
  wrapCheck({
    name: 'check_access',
    discipline: 'structure',
    command: 'check_access',
    params: { rulesets: ['iso_14122', 'osha_1910'] },
    key: 'findings',
    when: hasAccessElements,
  }),
  wrapCheck({
    name: 'check_electrical',
    discipline: 'electrical',
    command: 'check_electrical',
    params: {},
    key: 'findings',
    when: hasElectrical,
  }),
  integrityProvider,
];

/** Registers the built-in providers (idempotent by name): the coordination plugin's `onInstall`. */
export function registerBuiltinTodoProviders(): void {
  for (const provider of BUILTIN_TODO_PROVIDERS) registerTodoProvider(provider);
}
