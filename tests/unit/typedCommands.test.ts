/** KI7: the typed call signature (`CommandCallArgs`, as `src/ui/store/typedDispatch.ts` uses it) rejects wrong names / params at typecheck:tests (`@ts-expect-error`). */

import { describe, expect, it } from 'vitest';
import { createEmptyDocument, type CadDocument } from '@core/model/types';
import { execute } from '@core/commands/registry';
import type { CommandResult } from '@core/commands/types';
import type { CommandCallArgs, CommandName, CommandParams } from '@protocol/typedCommands';

/** `execute` behind the typed signature: the same runtime path, names and params checked at compile time. */
function executeTyped<K extends CommandName>(doc: CadDocument, name: K, ...[params]: CommandCallArgs<K>): CommandResult {
  const given: unknown = params;
  return execute(doc, name, given ?? {});
}

describe('typed command calls', () => {
  const doc = createEmptyDocument();

  it('equals execute for a well-typed call', () => {
    const params: CommandParams<'add_layer'> = { name: 'Walls', color: '#ff0000' };
    const typed = executeTyped(doc, 'add_layer', params);
    expect(typed.summary).toBe(execute(doc, 'add_layer', params).summary);
    expect(Object.keys(typed.document.layers)).toHaveLength(Object.keys(doc.layers).length + 1);
  });

  it('rejects wrong calls at compile time (the runtime still validates)', () => {
    // @ts-expect-error unknown command name
    executeTyped(doc, 'add_layr', { name: 'x' });
    // @ts-expect-error required param `name` missing
    executeTyped(doc, 'add_layer', {});
    // @ts-expect-error wrong param type
    const result = executeTyped(doc, 'add_layer', { name: 3 });
    expect(result.summary).toMatch(/rejected: invalid params/);
  });

  it('accepts an explicit undefined for an optional key (exactOptionalPropertyTypes)', () => {
    const result = executeTyped(doc, 'add_layer', { name: 'Roofs', color: undefined });
    expect(result.summary).not.toMatch(/rejected/);
  });

  it('checks core array params (3-vector delta)', () => {
    // @ts-expect-error `delta` must be a 3-vector
    executeTyped(doc, 'move_entities', { ids: [], delta: [1, 2] });
    expect(executeTyped(doc, 'move_entities', { ids: [], delta: [1, 2, 3] }).document).toBeDefined();
  });

  it('covers plugin commands (domain-aec, domain-cae)', () => {
    // @ts-expect-error `direction` is 'localToGrid' | 'gridToLocal'
    executeTyped(doc, 'transform_coordinates', { points: [[0, 0]], direction: 'sideways' });
    // @ts-expect-error `check` is one of the closed-form case names
    executeTyped(doc, 'hand_check', { check: 'not_a_case' });
    expect(executeTyped(doc, 'transform_coordinates', { points: [[0, 0]], direction: 'localToGrid' }).summary).toMatch(/calibration/);
  });

  it('lets params be omitted when a command needs none', () => {
    expect(executeTyped(doc, 'list_fonts').document).toBeDefined();
    // @ts-expect-error params are required when a key is required
    executeTyped(doc, 'add_layer');
  });
});
