// Which solvers this machine has (`GET /capabilities`), asked before a run so a missing one is explained with what to install instead of
// failing after the click. Unknown (offline, older backend) = no warning.

import { useEffect } from 'react';
import { create } from 'zustand';
import type { Capabilities, EngineTool, EngineToolId } from '@protocol/capabilities';
import { fetchCapabilities } from './serverCommands';
import { useStore } from './store';

interface EngineToolsState {
  /** null = not known (yet). */
  tools: Capabilities['tools'] | null;
  refresh(): Promise<void>;
}

export const useEngineToolsStore = create<EngineToolsState>()((set) => ({
  tools: null,
  refresh: async () => {
    try {
      const { tools } = await fetchCapabilities();
      set({ tools: Array.isArray(tools) ? tools : null });
    } catch {
      set({ tools: null });
    }
  },
}));

/** The tools among `needed` this machine does not have; asks the backend once it is connected. `needed` must be a stable array. */
export function useMissingTools(needed: readonly EngineToolId[]): readonly EngineTool[] {
  const online = useStore((s) => s.liveStatus === 'connected');
  const tools = useEngineToolsStore((s) => s.tools);
  useEffect(() => {
    if (online && useEngineToolsStore.getState().tools === null) void useEngineToolsStore.getState().refresh();
  }, [online]);
  return online && tools !== null ? tools.filter((tool) => !tool.available && needed.includes(tool.id)) : [];
}
