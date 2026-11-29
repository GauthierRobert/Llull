// Compile-time-checked `dispatch` (KI7): the command name and its params are checked against the registry-generated `CommandMap`.
// Same runtime path as `store.dispatch`; the untyped `dispatch(name: string, params?: unknown)` stays for computed names.

import type { CommandCallArgs, CommandName } from '@protocol/typedCommands';
import type { CadStoreState, DispatchOptions } from './storeTypes';
import { useStore } from './store';

export type TypedDispatch = <K extends CommandName>(name: K, ...args: CommandCallArgs<K, [options?: DispatchOptions]>) => void;

/** View of a store `dispatch` (e.g. from a `useStore` selector) with checked names and params. */
export function asTypedDispatch(dispatch: CadStoreState['dispatch']): TypedDispatch {
  return (name, ...args) => forward(dispatch, name, args);
}

/** Dispatch on the current store state (outside React); reads `dispatch` at call time. */
export const dispatchTyped: TypedDispatch = (name, ...args) => forward(useStore.getState().dispatch, name, args);

/** Calls `dispatch` with exactly the arguments given (an omitted `options` is not passed as `undefined`). */
function forward(dispatch: CadStoreState['dispatch'], name: string, args: readonly unknown[]): void {
  const [params, options] = args as readonly [unknown?, DispatchOptions?];
  if (args.length >= 2) dispatch(name, params, options);
  else if (args.length === 1) dispatch(name, params);
  else dispatch(name);
}
