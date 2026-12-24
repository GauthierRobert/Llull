// The command the backend is still computing, once it has taken long enough to need saying (a frame design runs ~10 s with nothing else on
// screen). UI-only.

import { create } from 'zustand';

/** Shorter than this a command just feels instant; a flashing notice would be noise. */
const SAY_AFTER_MS = 500;

export interface RunningCommand {
  readonly commandId: string;
  readonly name: string;
}

interface RunningCommandState {
  readonly commands: readonly RunningCommand[];
}

export const useRunningCommandStore = create<RunningCommandState>()(() => ({ commands: [] }));

/** Lists the command if it is still running after a moment; returns the function to call when it settles. */
export function trackRunningCommand(commandId: string, name: string): () => void {
  const later = setTimeout(
    () => useRunningCommandStore.setState((state) => ({ commands: [...state.commands, { commandId, name }] })),
    SAY_AFTER_MS,
  );
  return () => {
    clearTimeout(later);
    if (useRunningCommandStore.getState().commands.some((command) => command.commandId === commandId))
      useRunningCommandStore.setState((state) => ({ commands: state.commands.filter((command) => command.commandId !== commandId) }));
  };
}
