/** KI7: `executeTyped` runs the same path as `execute`; wrong names / params fail typecheck:tests (`@ts-expect-error`). */

import { describe, expect, it } from 'vitest';
import { createEmptyDocument } from '@core/model/types';
import { execute } from '@core/commands/registry';
import { executeTyped, type CommandParams } from '@protocol/typedCommands';

describe('executeTyped', () => {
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

  it('covers plugin commands', () => {
    // @ts-expect-error `delta` must be a 3-vector
    executeTyped(doc, 'move_entities', { ids: [], delta: [1, 2] });
    expect(executeTyped(doc, 'move_entities', { ids: [], delta: [1, 2, 3] }).document).toBeDefined();
  });
});
