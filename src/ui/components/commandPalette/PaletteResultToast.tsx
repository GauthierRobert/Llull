// Result toast: palette runs (the palette closes on run) and every refused / failed command from any surface. A done result times
// out (paused on hover / focus); a refusal or failure stays until dismissed or superseded. The live region stays mounted so each
// result is announced.

import React, { useEffect, useState } from 'react';
import { usePaletteStore } from '@ui/store';
import type { PaletteResult } from '@ui/store/paletteStore';
import { Icon } from '@ui/components/Icon';
import { IconButton } from '@ui/panels/PanelParts';
import { humanizeName } from './paramForm';

const TOAST_MS = 6000;

/** Keyed by result id: pause/timer state never leaks into the next one. */
function ResultCard({ result }: { result: PaletteResult }): React.ReactElement {
  const dismissResult = usePaletteStore((s) => s.dismissResult);
  const [paused, setPaused] = useState(false);

  const persistent = result.outcome !== 'ok';

  useEffect(() => {
    if (paused || persistent) return;
    const timer = window.setTimeout(dismissResult, TOAST_MS);
    return () => window.clearTimeout(timer);
  }, [paused, persistent, dismissResult]);

  return (
    <div
      className={`palette-toast palette-toast--${result.outcome}`}
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={() => setPaused(false)}
    >
      <span className="palette-toast__icon" aria-hidden="true">
        <Icon name={persistent ? 'info' : 'check'} size={14} />
      </span>
      <span className="palette-toast__text">
        <strong className="palette-toast__title">
          {humanizeName(result.commandName)}
          {result.outcome === 'ok' ? '' : result.outcome === 'refused' ? ' — not applied' : ' — failed'}
        </strong>
        <span className="palette-toast__summary">{result.summary}</span>
      </span>
      <IconButton icon="close" size={12} label="Dismiss result" title="Dismiss" onClick={dismissResult} />
    </div>
  );
}

export function PaletteResultToast(): React.ReactElement {
  const result = usePaletteStore((s) => s.result);
  return (
    <div className="palette-toast-region" role="status" aria-live="polite">
      {result !== null && <ResultCard key={result.id} result={result} />}
    </div>
  );
}
