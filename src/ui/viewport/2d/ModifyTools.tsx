// HTML overlay palette of the 2D modify tools, with a numeric input for distance / radius; state via callbacks.

import React, { useRef, useEffect } from 'react';
import { type IconName, Icon } from '@ui/components/Icon';
import { NumberField } from '@ui/components/NumberField';
import type { ModifyToolKind } from '@ui/store';
import { enterEscapeKeys } from '../enterEscapeKeys';
import type { ModifyToolPhase } from './useModifyTool';

interface ModifyToolsProps {
  activeTool: ModifyToolKind;
  phase: ModifyToolPhase;
  pendingValue: number;
  onToggleTool: (tool: ModifyToolKind) => void;
  onSetValue: (v: number) => void;
  onCommitValue: () => void;
}

interface ToolButton {
  tool: ModifyToolKind;
  label: string;
  hint: string;
  icon: IconName;
}

const TOOL_BUTTONS: ToolButton[] = [
  { tool: 'offset', label: 'Offset', hint: 'O', icon: 'modifyOffset' },
  { tool: 'fillet', label: 'Fillet', hint: 'F', icon: 'modifyFillet' },
  { tool: 'chamfer', label: 'Chamfer', hint: 'K', icon: 'modifyChamfer' },
  { tool: 'trim', label: 'Trim', hint: 'T', icon: 'modifyTrim' },
  { tool: 'extend', label: 'Extend', hint: 'X', icon: 'modifyExtend' },
  { tool: 'explode', label: 'Explode', hint: 'E', icon: 'modifyExplode' },
];

function phaseHint(tool: ModifyToolKind, phase: ModifyToolPhase): string | null {
  if (phase === 'idle' || tool === 'none') return null;
  switch (tool) {
    case 'explode':
      return 'Click a polyline to explode.';
    case 'offset':
      if (phase === 'pick-entity') return 'Click an entity to offset (Shift-click adds more, Enter continues).';
      if (phase === 'enter-value') return 'Enter offset distance, then press Enter.';
      return null;
    case 'trim':
      if (phase === 'pick-entity') return 'Click the line to trim (Shift-click adds more, Enter continues).';
      if (phase === 'pick-boundary') return 'Click the boundary line.';
      return null;
    case 'extend':
      if (phase === 'pick-entity') return 'Click the line to extend (Shift-click adds more, Enter continues).';
      if (phase === 'pick-boundary') return 'Click the boundary line.';
      return null;
    case 'fillet':
      if (phase === 'pick-entity') return 'Click a polyline to fillet.';
      if (phase === 'pick-vertex') return 'Click near a vertex to fillet.';
      if (phase === 'enter-value') return 'Enter fillet radius, then press Enter.';
      return null;
    case 'chamfer':
      if (phase === 'pick-entity') return 'Click a polyline to chamfer.';
      if (phase === 'pick-vertex') return 'Click near a vertex to chamfer.';
      if (phase === 'enter-value') return 'Enter chamfer distance, then press Enter.';
      return null;
    default:
      return null;
  }
}

function valueLabel(tool: ModifyToolKind): string {
  return tool === 'fillet' ? 'Radius' : 'Distance';
}

export function ModifyTools({
  activeTool,
  phase,
  pendingValue,
  onToggleTool,
  onSetValue,
  onCommitValue,
}: ModifyToolsProps): React.ReactElement {
  const inputRef = useRef<HTMLInputElement | null>(null);

  // Focus the input when the enter-value phase begins.
  useEffect(() => {
    if (phase === 'enter-value' && inputRef.current) {
      inputRef.current.focus();
      inputRef.current.select();
    }
  }, [phase]);

  const hint = phaseHint(activeTool, phase);

  return (
    <>
      <div className="vp-tool-palette vp-tool-palette--modify" role="toolbar" aria-label="2D modify tools">
        {TOOL_BUTTONS.map(({ tool, label, hint: kbHint, icon }) => (
          <button
            key={tool}
            type="button"
            className={`draw-tool-btn${activeTool === tool ? ' draw-tool-btn--active' : ''}`}
            onClick={() => onToggleTool(tool)}
            aria-pressed={activeTool === tool}
            title={`${label} (${kbHint})`}
            aria-label={label}
          >
            <Icon name={icon} size={16} />
          </button>
        ))}

        {phase === 'enter-value' && (
          <div className="vp-popover modify-tool-input-row">
            <label className="vp-field-label" htmlFor="modify-value-input">
              {valueLabel(activeTool)}
            </label>
            <NumberField
              id="modify-value-input"
              ref={inputRef}
              className="modify-tool-input"
              min={0.001}
              step={0.1}
              value={pendingValue}
              onValueChange={onSetValue}
              onKeyDown={enterEscapeKeys({ onEnter: onCommitValue })}
              aria-label={`${valueLabel(activeTool)} value`}
            />
            <button type="button" className="vp-primary-btn" onClick={onCommitValue} aria-label="Apply">
              Apply
            </button>
          </div>
        )}
      </div>

      {hint && (
        <div className="vp-hint" role="status" aria-live="polite">
          {hint}
        </div>
      )}
    </>
  );
}
