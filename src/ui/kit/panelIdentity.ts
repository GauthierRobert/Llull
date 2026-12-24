// Who the mounted panel is, given by its host: headers then use the same name as the rail button that opened them.

import { createContext } from 'react';

interface PanelIdentity {
  readonly label: string;
  /** One line: what the panel is for. */
  readonly description: string;
}

/** null = mounted on its own (tests, dialogs): the header keeps the panel's own title. */
export const PanelIdentityContext = createContext<PanelIdentity | null>(null);
