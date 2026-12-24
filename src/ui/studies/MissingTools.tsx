// "This machine has no solver": what is missing and what to install, shown where a study would run.

import React from 'react';
import type { EngineTool } from '@protocol/capabilities';
import { useEngineToolsStore } from '@ui/store/engineToolsStore';

export function MissingTools({ tools, id }: { tools: readonly EngineTool[]; id?: string }): React.ReactElement | null {
  const refresh = useEngineToolsStore((s) => s.refresh);
  if (tools.length === 0) return null;
  return (
    <div className="missing-tools" role="note" id={id} data-testid="missing-tools">
      {tools.map((tool) => (
        <p key={tool.id}>
          <strong>{tool.label} is not installed on this machine.</strong> {tool.hint}
        </p>
      ))}
      <button type="button" className="btn btn--ghost btn--sm" onClick={() => void refresh()}>
        Check again
      </button>
    </div>
  );
}
