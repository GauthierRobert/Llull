// Compile-time-checked `dispatch` (KI7): the command name and its params are checked against the registry-generated `CommandMap`.
// Same runtime path as `store.dispatch`; the untyped `dispatch(name: string, params?: unknown)` stays for computed names.

import type { CommandName, CommandParams } from '@protocol/typedCommands';
import type { CadStoreState, DispatchOptions } from './storeTypes';
import { useStore } from './store';

export type TypedDispatch = <K extends CommandName>(name: K, params: CommandParams<K>, options?: DispatchOptions) => void;

/** View of a store `dispatch` (e.g. from a `useStore` selector) with checked names and params. */
export function asTypedDispatch(dispatch: CadStoreState['dispatch']): TypedDispatch {
  return dispatch;
}

/** Dispatch on the current store state (outside React); reads `dispatch` at call time. */
export const dispatchTyped: TypedDispatch = (name, params, options) => useStore.getState().dispatch(name, params, options);
